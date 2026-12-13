/**
 * Re-encrypt stored broker passwords and Telegram sessions with the CURRENT key.
 * Never prints a secret; only counts and document ids.
 *
 * Rotation procedure (see docs/deployment.md "Credential key rotation"):
 *   1. Generate a key:  node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
 *   2. .env: BROKER_CREDENTIAL_PREVIOUS_KEYS=<old key>   BROKER_CREDENTIAL_ENCRYPTION_KEY=<new key>
 *   3. Reload the API (it now reads both keys and writes with the new one).
 *   4. Dry run:  node scripts/rotate-credentials.cjs
 *   5. Apply:    node scripts/rotate-credentials.cjs --apply
 *   6. Dry run again: every value must report "current". Then remove the old key from
 *      BROKER_CREDENTIAL_PREVIOUS_KEYS and reload.
 *
 * Options: --apply (write changes; default is a dry run), DIST_DIR (default: dist), MONGODB_URI (default: from .env).
 * Each write is conditional on the stored ciphertext being unchanged, so a value saved by the app meanwhile is
 * left alone (and reported) instead of being overwritten.
 */
const fs = require('node:fs');
const path = require('node:path');
const mongoose = require('mongoose');

const apply = process.argv.includes('--apply');

function readDotEnv() {
  const out = {};
  for (const file of [path.resolve('.env'), path.resolve('..', '.env')]) {
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && out[m[1]] === undefined) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
    break;
  }
  return out;
}

const dotenv = readDotEnv();
const env = (name) => (process.env[name] !== undefined ? process.env[name] : dotenv[name]);
const dist = path.resolve(process.env.DIST_DIR || 'dist');
const { CredentialEncryptionService } = require(path.join(dist, 'brokers/credential-encryption.service.js'));

async function main() {
  const crypto = new CredentialEncryptionService({ get: env });
  if (!crypto.hasCurrentKey()) {
    console.error('BROKER_CREDENTIAL_ENCRYPTION_KEY is not set to a 64-hex key. Nothing to rotate to.');
    process.exit(2);
  }
  const uri = env('MONGODB_URI');
  if (!uri) {
    console.error('MONGODB_URI is not set.');
    process.exit(2);
  }
  const conn = await mongoose.createConnection(uri, { serverSelectionTimeoutMS: 10_000 }).asPromise();
  const db = conn.db;
  const report = [];

  async function rotate(label, collection, read, write) {
    const stats = { label, total: 0, current: 0, previous: 0, plain: 0, rewritten: 0, changedMeanwhile: 0, failed: [] };
    const cursor = db.collection(collection).find({}, { projection: { _id: 1, ...read.projection } });
    for await (const doc of cursor) {
      const value = read.extract(doc);
      if (!value || !value.ciphertext) continue;
      stats.total += 1;
      let opened;
      try {
        opened = crypto.decryptWithSource(value);
      } catch {
        stats.failed.push(String(doc._id));
        continue;
      }
      if (opened.source === 'current') {
        stats.current += 1;
        continue;
      }
      if (opened.source === 'plain') stats.plain += 1;
      else stats.previous += 1;
      if (!apply) continue;
      const next = crypto.encrypt(opened.plaintext);
      const result = await db.collection(collection).updateOne(
        { _id: doc._id, ...write.match(value) },
        { $set: write.set(next) },
      );
      if (result.modifiedCount === 1) stats.rewritten += 1;
      else stats.changedMeanwhile += 1;
    }
    report.push(stats);
  }

  await rotate(
    'broker account passwords',
    'brokerAccounts',
    { projection: { password: 1 }, extract: (d) => d.password },
    {
      match: (v) => ({ 'password.ciphertext': v.ciphertext, 'password.iv': v.iv }),
      set: (n) => ({ password: n }),
    },
  );
  await rotate(
    'Telegram sessions',
    'telegram_user_links',
    {
      projection: { sessionCiphertext: 1, sessionIv: 1, sessionAuthTag: 1 },
      extract: (d) => (d.sessionCiphertext !== undefined
        ? { ciphertext: d.sessionCiphertext, iv: d.sessionIv, authTag: d.sessionAuthTag }
        : undefined),
    },
    {
      match: (v) => ({ sessionCiphertext: v.ciphertext, sessionIv: v.iv }),
      set: (n) => ({ sessionCiphertext: n.ciphertext, sessionIv: n.iv, sessionAuthTag: n.authTag }),
    },
  );

  await conn.close();
  console.log(apply ? 'Mode: APPLY' : 'Mode: dry run (pass --apply to write)');
  let failed = 0;
  for (const s of report) {
    failed += s.failed.length;
    console.log(
      `${s.label}: ${s.total} stored · ${s.current} on current key · ${s.previous} on a previous key · `
      + `${s.plain} unencrypted (base64)`
      + (apply ? ` · ${s.rewritten} re-encrypted · ${s.changedMeanwhile} changed meanwhile (left alone)` : ''),
    );
    if (s.failed.length) {
      console.log(`  could not decrypt with any configured key: ${s.failed.length} (ids: ${s.failed.slice(0, 20).join(', ')}${s.failed.length > 20 ? ', …' : ''})`);
    }
  }
  if (failed) {
    console.log('Some values could not be decrypted. Do NOT remove any old key until they are resolved.');
  }
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(`Rotation failed: ${error && error.message}`);
  process.exit(1);
});
