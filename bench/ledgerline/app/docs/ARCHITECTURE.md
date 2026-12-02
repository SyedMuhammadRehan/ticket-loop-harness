# Ledgerline

Subscription billing for accounts that pay in different currencies, with a double-entry
general ledger kept in US dollars. Node 18+, no dependencies, an in-memory store.

## Layers

| Layer | Files | May depend on |
|---|---|---|
| API | `src/api/app.js`, `src/api/server.js` | everything below |
| Security | `src/security/apikeys.js`, `src/security/webhooks.js` | the domain |
| Domain | `subscriptions`, `invoices`, `payments`, `refunds`, `ledger` | the core |
| Core | `money`, `fx`, `periods`, `errors`, `store` | nothing above |

The domain never requires the API or security layers; `npm run lint` enforces it.
Domain functions throw a `DomainError` with a code; the API maps each code to a status in
`STATUS_BY_CODE` and never matches on message text.

## Money

- Every amount is a whole number of minor units of its currency: cents for USD, EUR and PKR,
  yen for JPY, fils for KWD (three decimals). Never floats.
- Every rounding to a minor unit — conversion, proration, usage pricing — is **half to even**
  (banker's rounding), so a ledger summed over many entries does not drift one way.
- Rates in `src/fx.js` are units of each currency per 1 USD, with at most six decimals.

## The ledger

- The books are in USD (`store.booksCurrency`). Each amount is converted once, when it is booked.
- Accounts: `cash`, `receivable`, `revenue`.
- Every journal entry balances: its debits equal its credits. The trial balance (the sum of
  every account) is therefore always zero; finance checks it every night.
- Finalizing an invoice: debit receivable, credit revenue. A payment: debit cash, credit
  receivable. A refund: debit revenue, credit cash.

## Subscriptions

- Monthly, billed in advance. A subscription's periods run from its anchor day of one month to
  the anchor day of the next. When a month is shorter than the anchor day, the period ends on
  that month's last day, and the next period goes back to the anchor day: a subscription
  started on 31 January renews on 28 February (29 in a leap year), then on 31 March.
- A plan change mid-period credits the unused part of the old plan and charges the rest of the
  period on the new one, each by the days actually left in that period over its actual length.

## Invoices

- Drafts can be edited and voided. Finalizing books the revenue.
- An invoice gets its number when it is finalized: `INV-<year of its issue day>-<six digits>`,
  consecutive and without gaps within each year, starting from 000001. Drafts and voided drafts
  have no number.

## Payments

- `POST /payments` takes an `Idempotency-Key` header. Keys are scoped to the account that sent
  them. A retry with the same key and the same request returns the original payment with
  status 200; the same key with a different request is refused with 422
  `IDEMPOTENCY_MISMATCH`.

## Webhooks

- The card processor posts events to `/webhooks/processor`, signed with the shared secret
  (`processor-signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">`).
- `payment.disputed` marks the payment disputed.
