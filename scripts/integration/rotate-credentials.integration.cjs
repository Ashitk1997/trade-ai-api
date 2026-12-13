/**
 * Integration check for scripts/rotate-credentials.cjs against a REAL MongoDB (throwaway database).
 * Uses fixed test keys only; never reads the real .env key.
 *
 *   npx tsc -p tsconfig.build.json --outDir .di-check-dist --incremental false
 *   INTEGRATION_MONGODB_URI=mongodb://127.0.0.1:27017/tradeai_it_rotate node scripts/integration/rotate-credentials.integration.cjs
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const mongoose = require(path.resolve('node_modules/mongoose'));
const { CredentialEncryptionService } = require(path.resolve(process.env.DIST_DIR || '.di-check-dist', 'brokers/credential-encryption.service.js'));
const uri = process.env.INTEGRATION_MONGODB_URI;
if (!uri || !/\/(tradeai_it|tradeai_di_check)[^/]*$/.test(uri)) {
  console.error('Set INTEGRATION_MONGODB_URI to a throwaway database named tradeai_it* (it will be dropped).');
  process.exit(2);
}
const OLD = 'ab'.repeat(32), NEW = 'cd'.repeat(32), OTHER = 'ef'.repeat(32);
const svc = (cur, prev) => new CredentialEncryptionService({ get: (n) => n === 'BROKER_CREDENTIAL_ENCRYPTION_KEY' ? cur : n === 'BROKER_CREDENTIAL_PREVIOUS_KEYS' ? prev : undefined });
const run = (args, extra) => {
  try {
    return { code: 0, out: execFileSync('node', ['scripts/rotate-credentials.cjs', ...args], { env: { ...process.env, DIST_DIR: process.env.DIST_DIR || '.di-check-dist', MONGODB_URI: uri, ...extra }, encoding: 'utf8' }) };
  } catch (e) { return { code: e.status, out: String(e.stdout) + String(e.stderr) }; }
};
(async () => {
  const conn = await mongoose.createConnection(uri).asPromise();
  await conn.dropDatabase();
  const db = conn.db;
  const oldS = svc(OLD), plainS = svc(), otherS = svc(OTHER);
  await db.collection('brokerAccounts').insertMany([
    { _id: 1, password: oldS.encrypt('pw-old-1') },
    { _id: 2, password: plainS.encrypt('pw-plain-2') },
    { _id: 3, password: svc(NEW).encrypt('pw-new-3') },
    { _id: 4, password: otherS.encrypt('pw-unknown-4') },
  ]);
  const t = oldS.encrypt('tg-session-xyz');
  await db.collection('telegram_user_links').insertOne({ _id: 9, sessionCiphertext: t.ciphertext, sessionIv: t.iv, sessionAuthTag: t.authTag });
  const res = [];
  const check = async (name, fn) => { try { await fn(); res.push('PASS  ' + name); } catch (e) { res.push('FAIL  ' + name + '\n   ' + e.message); } };

  await check('refuses without a current key', async () => {
    const r = run([], { BROKER_CREDENTIAL_ENCRYPTION_KEY: '', BROKER_CREDENTIAL_PREVIOUS_KEYS: OLD });
    assert.equal(r.code, 2);
  });
  await check('dry run reports counts, writes nothing, never prints secrets, flags undecryptable id', async () => {
    const before = JSON.stringify(await db.collection('brokerAccounts').find().toArray());
    const r = run([], { BROKER_CREDENTIAL_ENCRYPTION_KEY: NEW, BROKER_CREDENTIAL_PREVIOUS_KEYS: OLD });
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /broker account passwords: 4 stored · 1 on current key · 1 on a previous key · 1 unencrypted/);
    assert.match(r.out, /Telegram sessions: 1 stored · 0 on current key · 1 on a previous key/);
    assert.match(r.out, /ids: 4\b/);
    assert.doesNotMatch(r.out, /pw-|tg-session|abab|cdcd/);
    assert.equal(JSON.stringify(await db.collection('brokerAccounts').find().toArray()), before);
  });
  await check('apply re-encrypts old-key and base64 values with the new key; others untouched', async () => {
    const r = run(['--apply'], { BROKER_CREDENTIAL_ENCRYPTION_KEY: NEW, BROKER_CREDENTIAL_PREVIOUS_KEYS: OLD });
    assert.match(r.out, /2 re-encrypted/);
    assert.match(r.out, /Telegram sessions: .* 1 re-encrypted/);
    const only = svc(NEW);
    const rows = await db.collection('brokerAccounts').find().sort({ _id: 1 }).toArray();
    assert.equal(only.decrypt(rows[0].password), 'pw-old-1');
    assert.equal(only.decrypt(rows[1].password), 'pw-plain-2');
    assert.notEqual(rows[1].password.iv, 'plain');
    assert.equal(only.decrypt(rows[2].password), 'pw-new-3');
    assert.throws(() => only.decrypt(rows[3].password));
    const tg = await db.collection('telegram_user_links').findOne({ _id: 9 });
    assert.equal(only.decrypt({ ciphertext: tg.sessionCiphertext, iv: tg.sessionIv, authTag: tg.sessionAuthTag }), 'tg-session-xyz');
  });
  await check('second dry run: everything decryptable is on the current key', async () => {
    const r = run([], { BROKER_CREDENTIAL_ENCRYPTION_KEY: NEW, BROKER_CREDENTIAL_PREVIOUS_KEYS: '' });
    assert.match(r.out, /broker account passwords: 4 stored · 3 on current key · 0 on a previous key · 0 unencrypted/);
    assert.match(r.out, /Telegram sessions: 1 stored · 1 on current key/);
  });
  await conn.dropDatabase(); await conn.close();
  console.log(res.join('\n'));
  const failed = res.filter((r) => r.startsWith('FAIL')).length;
  console.log(`\n${res.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
