# TradeAI Pro API

NestJS API for TradeAI Pro. This repository owns backend code, MongoDB persistence, authentication, and API configuration.

## Setup

- Node.js 20 or newer and npm 10 or newer
- MongoDB

1. Copy `.env.example` to `.env` and set a private `JWT_SECRET` and `MONGODB_URI`.
2. Set `META_RPC_API_KEY` from the MetaRPC control panel. It is the service API key and is not the terminal `id` returned during connection.
3. If you already have broker accounts or Telegram group login in this database, keep the same `BROKER_CREDENTIAL_ENCRYPTION_KEY` (optional for brand-new installs).
4. Run `npm install` in this directory.
5. Run `npm run start:dev` to start the API on port 4000.

## Broker connections

Authenticated routes are `POST /brokers/accounts`, `GET /brokers/accounts`, `POST /brokers/accounts/:accountId/connect`, `GET /brokers/accounts/:accountId/status`, and `POST /brokers/accounts/:accountId/disconnect`. Broker passwords are encrypted at rest when `BROKER_CREDENTIAL_ENCRYPTION_KEY` is set. The MetaRPC API key is read only from server environment configuration. MT4 and MT5 use separate MetaRPC hosts. Connect/status/disconnect are implemented; `POST /brokers/accounts/:accountId/orders` places MT5 market orders on a connected terminal via MetaRPC `OrderSend`.

Run `npm run typecheck`, `npm run build`, and `npm test` for validation.

## Telegram group sync

Sync scans both current and archived Telegram dialogs. After a successful, non-empty scan, saved group entries that are no longer in those dialogs are removed, along with their listening settings; previously ingested signals are not deleted. A failed or empty scan leaves the saved list unchanged and reports an error.

Live message forwarding reads messages using the connected Telegram user account and sends them as the configured `TELEGRAM_BOT_TOKEN` bot, without the original sender. The bot needs send permission in the destination, but does not need to join source groups. Text and common photo, video, audio, voice, animation, sticker, video-note and document media are supported. Telegram's content protection is respected; protected, self-destructing, unsupported or oversized media are not relayed and failures are logged.

Smart Order is optional and replaces the normal Telegram auto-trade orders while enabled. Configure one or more orders per selected MT5 account, with lots and SL/TP distances in price units (1 point means a price difference of 1). The Telegram signal supplies the entry; a zone uses its midpoint, and market-only signals without an entry are skipped. The normal entry-tolerance rule decides market versus pending; market fills may differ from the signal entry, while SL/TP are calculated from the signal entry. Signal SL/TP are not required. Existing trail and profit protection remain active, and the configured TP is attached even when trailing is enabled. Orders are skipped for netting accounts or when the account mode cannot be verified as hedging. MT5 auto-trade must also be enabled.

## Billing

Default **`BILLING_MODE=manual`**: UPI QR on web → user submits UTR + payer name + screenshot → super admin approves under `/admin` → `selectPlan` runs.

Configure:

- `MANUAL_PAYMENT_UPI_ID` — your UPI VPA (amount is embedded in the QR via `MANUAL_PAYMENT_USD_INR`).
- `MANUAL_PAYMENT_PAYEE_NAME` — name shown in UPI apps.

**Stripe (later):** set `BILLING_MODE=stripe` plus `STRIPE_SECRET_KEY`, prices, and `STRIPE_WEBHOOK_SECRET`. Webhook: `POST /billing/webhook/stripe` (raw body in `main.ts`). Portal after checkout saves `stripeCustomerId`.

**Dev catalog:** `BILLING_MODE=catalog` — instant plan change without payment.

**Optional India gateways (configure keys now, switch later):**

| `BILLING_MODE` | Env keys | Webhook |
|----------------|----------|---------|
| `razorpay` | `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | `POST /billing/webhook/razorpay` |
| `cashfree` | `CASHFREE_APP_ID`, `CASHFREE_SECRET_KEY` | `POST /billing/webhook/cashfree` |
| `payu` | `PAYU_MERCHANT_KEY`, `PAYU_MERCHANT_SALT` | `POST /billing/webhook/payu` |

Checkout entry: `POST /billing/gateway/checkout` (also `POST /billing/checkout`). Until full SDK wiring, keys return `pending_integration` with setup hints. `GET /billing/payment-mode` lists all gateways and which is active.

## Super admin

Set `SUPER_ADMIN_EMAILS=you@domain.com` in `.env` (comma-separated). New sign-ups with those emails get `super_admin`. Existing users: set `role: "super_admin"` in MongoDB and sign in again.

Super admin APIs (JWT): `GET /admin/users`, `PATCH /admin/users/:id/role`, `PATCH /admin/users/:id/subscription`, `PATCH /admin/users/:id/suspended`, `GET /admin/audit`. Staff (`admin` or `super_admin`) can call `GET /admin/overview` only.