#!/usr/bin/env node
/**
 * One-time login: prints a StringSession for TELEGRAM_USER_SESSION in .env
 *
 * Usage (from trade-ai-api):
 *   TELEGRAM_API_ID=... TELEGRAM_API_HASH=... node scripts/telegram-user-login.mjs
 */
import input from 'input';

const apiId = Number(process.env.TELEGRAM_API_ID);
const apiHash = String(process.env.TELEGRAM_API_HASH ?? '').trim();
if (!apiId || !apiHash) {
  console.error('Set TELEGRAM_API_ID and TELEGRAM_API_HASH first (from https://my.telegram.org).');
  process.exit(1);
}

const { TelegramClient } = await import('telegram');
const { StringSession } = await import('telegram/sessions');

const client = new TelegramClient(new StringSession(''), apiId, apiHash, { connectionRetries: 5 });
await client.start({
  phoneNumber: async () => input.text('Phone (+91...): '),
  password: async () => input.text('2FA password (if any): '),
  phoneCode: async () => input.text('Telegram code: '),
  onError: (err) => console.error(err),
});

const session = client.session.save();
console.log('\nAdd to trade-ai-api/.env:\n');
console.log(`TELEGRAM_USER_SESSION=${session}`);
await client.disconnect();