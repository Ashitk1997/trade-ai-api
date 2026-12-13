export function parseJwtAccessTokenTtlSeconds(raw: unknown, fallback = 86_400): number {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const value = String(raw).trim().toLowerCase();
  if (/^\d+$/.test(value)) {
    return Number.parseInt(value, 10);
  }
  const duration = value.match(/^(\d+(?:\.\d+)?)([smhd])$/);
  if (!duration) {
    throw new Error('JWT_ACCESS_TOKEN_TTL_SECONDS must be seconds (e.g. 86400) or a duration like 1d, 12h, 30m.');
  }
  const amount = Number(duration[1]);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('JWT_ACCESS_TOKEN_TTL_SECONDS duration must be greater than zero.');
  }
  const unit = duration[2];
  const multipliers: Record<string, number> = { s: 1, m: 60, h: 3_600, d: 86_400 };
  return Math.round(amount * multipliers[unit]!);
}

export function validateEnvironment(
  environment: Record<string, unknown>,
): Record<string, unknown> {
  const port = Number(environment.PORT ?? 4000);
  const throttleTtl = Number(environment.THROTTLE_TTL_SECONDS ?? 60);
  const throttleLimit = Number(environment.THROTTLE_LIMIT ?? 30);
  let jwtExpiresIn: number;
  try {
    jwtExpiresIn = parseJwtAccessTokenTtlSeconds(environment.JWT_ACCESS_TOKEN_TTL_SECONDS, 86_400);
  } catch (error) {
    throw error instanceof Error ? error : new Error('JWT_ACCESS_TOKEN_TTL_SECONDS is invalid.');
  }
  const jwtSecret = String(environment.JWT_SECRET ?? '');
  const mongoUri = String(environment.MONGODB_URI ?? '');
  const brokerCredentialKey = String(environment.BROKER_CREDENTIAL_ENCRYPTION_KEY ?? '');
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be a valid TCP port.');
  }
  if (!Number.isInteger(throttleTtl) || throttleTtl < 1) {
    throw new Error('THROTTLE_TTL_SECONDS must be a positive integer.');
  }
  if (!Number.isInteger(throttleLimit) || throttleLimit < 1) {
    throw new Error('THROTTLE_LIMIT must be a positive integer.');
  }
  if (!Number.isInteger(jwtExpiresIn) || jwtExpiresIn < 60) {
    throw new Error('JWT_ACCESS_TOKEN_TTL_SECONDS must be an integer of at least 60.');
  }
  if (jwtSecret.length < 32 || jwtSecret.startsWith('replace-this')) {
    throw new Error('JWT_SECRET must be a private value of at least 32 characters.');
  }
  if (!/^mongodb(?:\+srv)?:\/\//.test(mongoUri)) {
    throw new Error('MONGODB_URI must be a valid MongoDB connection URI.');
  }
  if (brokerCredentialKey && !/^[a-f\d]{64}$/i.test(brokerCredentialKey)) {
    throw new Error('BROKER_CREDENTIAL_ENCRYPTION_KEY must be 64 hexadecimal characters.');
  }
  return {
    ...environment,
    NODE_ENV: environment.NODE_ENV ?? 'development',
    PORT: port,
    WEB_ORIGIN: environment.WEB_ORIGIN ?? 'http://localhost:3000',
    MONGODB_URI: mongoUri,
    JWT_SECRET: jwtSecret,
    BROKER_CREDENTIAL_ENCRYPTION_KEY: brokerCredentialKey,
    META_RPC_API_KEY: environment.META_RPC_API_KEY ?? '',
    POSITION_PROFIT_STREAM_MS: String(environment.POSITION_PROFIT_STREAM_MS ?? '500'),
    POSITION_TICKETS_STREAM_MS: String(environment.POSITION_TICKETS_STREAM_MS ?? '500'),
    POSITION_MONITOR_ENABLED: String(environment.POSITION_MONITOR_ENABLED ?? 'true'),
    TELEGRAM_BOT_TOKEN: String(environment.TELEGRAM_BOT_TOKEN ?? ''),
    TELEGRAM_CHAT_ID: String(environment.TELEGRAM_CHAT_ID ?? ''),
    JWT_ACCESS_TOKEN_TTL_SECONDS: jwtExpiresIn,
    THROTTLE_TTL_SECONDS: throttleTtl,
    THROTTLE_LIMIT: throttleLimit,
    STRIPE_SECRET_KEY: String(environment.STRIPE_SECRET_KEY ?? ''),
    STRIPE_WEBHOOK_SECRET: String(environment.STRIPE_WEBHOOK_SECRET ?? ''),
    STRIPE_PRICE_PRO: String(environment.STRIPE_PRICE_PRO ?? ''),
    STRIPE_PRICE_NEXUS: String(environment.STRIPE_PRICE_NEXUS ?? ''),
    SUPER_ADMIN_EMAILS: String(environment.SUPER_ADMIN_EMAILS ?? ''),
    BILLING_MODE: String(environment.BILLING_MODE ?? 'manual'),
    MANUAL_PAYMENT_UPI_ID: String(environment.MANUAL_PAYMENT_UPI_ID ?? ''),
    MANUAL_PAYMENT_PAYEE_NAME: String(environment.MANUAL_PAYMENT_PAYEE_NAME ?? 'Trade Nexus AI'),
    MANUAL_PAYMENT_USD_INR: String(environment.MANUAL_PAYMENT_USD_INR ?? '84'),
    RAZORPAY_KEY_ID: String(environment.RAZORPAY_KEY_ID ?? ''),
    RAZORPAY_KEY_SECRET: String(environment.RAZORPAY_KEY_SECRET ?? ''),
    RAZORPAY_WEBHOOK_SECRET: String(environment.RAZORPAY_WEBHOOK_SECRET ?? ''),
    CASHFREE_APP_ID: String(environment.CASHFREE_APP_ID ?? ''),
    CASHFREE_SECRET_KEY: String(environment.CASHFREE_SECRET_KEY ?? ''),
    CASHFREE_ENV: String(environment.CASHFREE_ENV ?? 'sandbox'),
    PAYU_MERCHANT_KEY: String(environment.PAYU_MERCHANT_KEY ?? ''),
    PAYU_MERCHANT_SALT: String(environment.PAYU_MERCHANT_SALT ?? ''),
    PAYU_ENV: String(environment.PAYU_ENV ?? 'test'),
    NEWS_PROVIDER: String(environment.NEWS_PROVIDER ?? 'fmp'),
    NEWS_API_KEY: String(environment.NEWS_API_KEY ?? ''),
    NEWS_API_BASE_URL: String(environment.NEWS_API_BASE_URL ?? ''),
    NEWS_SYNC_INTERVAL: String(environment.NEWS_SYNC_INTERVAL ?? '300000'),
    NEWS_TIMEZONE: String(environment.NEWS_TIMEZONE ?? 'Asia/Kolkata'),
    NEWS_STALE_POLICY: String(environment.NEWS_STALE_POLICY ?? 'block'),
    NEWS_STALE_MAX_AGE_MS: String(environment.NEWS_STALE_MAX_AGE_MS ?? '900000'),
    NEWS_TELEGRAM_ALERTS: String(environment.NEWS_TELEGRAM_ALERTS ?? 'true'),
    NEWS_TE_SECRET: String(environment.NEWS_TE_SECRET ?? ''),
    NEWS_TRADE_FILTER_ENABLED: String(environment.NEWS_TRADE_FILTER_ENABLED ?? 'false'),
    FIREBASE_SERVICE_ACCOUNT_JSON: String(environment.FIREBASE_SERVICE_ACCOUNT_JSON ?? ''),
    FIREBASE_SERVICE_ACCOUNT_PATH: String(environment.FIREBASE_SERVICE_ACCOUNT_PATH ?? ''),
    UPSTOX_ANALYTICS_TOKEN: String(environment.UPSTOX_ANALYTICS_TOKEN ?? ''),
    UPSTOX_ACCESS_TOKEN: String(environment.UPSTOX_ACCESS_TOKEN ?? ''),
    UPSTOX_DEV_ACCESS_TOKEN: String(environment.UPSTOX_DEV_ACCESS_TOKEN ?? ''),
  };
}