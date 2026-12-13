# Billing Flow

There are two financial systems. They share no collections and no totals.

| | A. Company MRPC costs | B. Customer subscriptions |
|---|---|---|
| Who pays whom | AshnikTech → MRPC provider | Customer → AshnikTech |
| Collections | `companyWallets`, `mrpcRecharges`, `billingLedger`, `usageReconciliations` (new) | `subscriptions`, `billing_plans`, `payment_requests` (existing) |
| Routes | `/api/v1/billing/*` (admin) | `/billing/*` (existing) |

## A. Company MRPC costs

### Inputs

1. **Connected time**, recorded automatically: a usage segment opens when an account's terminal connects and closes when the terminal is released. Open segments count only up to their last healthy check.
2. **Rate** (`ratePerTerminalHour`): the provider's price, set by a super admin. Used for estimates only.
3. **Provider balance snapshots**: a super admin reads the balance on the provider dashboard and records it with its timestamp.
4. **Recharges**: a super admin records each top-up already paid at the provider (unique `reference` stops double entry).
5. **Provider invoices**: at month end a super admin enters the provider's charge for the month.

### Estimated balance

```
estimatedBalance = lastProviderSnapshot
                 + recharges paid after the snapshot
                 − connectedHoursSinceSnapshot × ratePerTerminalHour
```
Without a snapshot, the estimate starts at 0 and adds all recharges. The API labels it as an estimate; the provider balance is authoritative. Record a fresh snapshot whenever you look at the provider dashboard.

### Low-balance alert

The process with the `billing-worker` role (and the `company-billing:alerts` lease) checks hourly. When `estimatedBalance ≤ lowBalanceThreshold` (threshold > 0), it logs a warning and sends a push notification to every super admin, at most once per 12 hours.

### Monthly reconciliation

`POST /api/v1/billing/mrpc-usage/reconciliations` for a completed month:
- computes estimated hours and cost from the segments,
- stores the provider-reported cost, `variance = provider − estimate`, `varianceRatio`, and `withinTolerance` (default 5 %),
- appends a `provider_charge` ledger debit.
A month can be reconciled once. Persistent variance means the rate is wrong or the provider bills on a different basis (e.g. per terminal created rather than per hour); adjust the rate or record an `adjustment`.

### Recharging

Nothing in the system recharges MRPC automatically and there is no provider payment API in this code. `autoRechargeAuthorized` is stored for a future integration and has no effect.

## B. Customer subscriptions (existing, with one addition)

Plans `starter | pro | nexus`, statuses `trialing | active | past_due | canceled`, gateways Razorpay / Cashfree / PayU / Stripe / manual UPI, limits on MT5 accounts and active strategies. Unchanged.

### Addition: expiry handling for automation

With `SUBSCRIPTION_GATE_AUTOMATION=true`, when a subscription is `past_due`, `canceled`, or a starter period has ended:

| Action | Behaviour |
|---|---|
| New Telegram / Fusion automated entry | **refused**, customer notified with the reason |
| Trailing SL, profit protection, TP ladders on open positions | continue |
| Manual close, SL/TP modify | allowed |
| Terminal connection | kept; never disconnected for billing reasons |
| Existing open positions | never closed for billing reasons |

Not yet done (Increment 4): admin notification on expiry, yearly plans, invoices, per-extra-account charges, gating of strategy auto-trade entries.
