# Done — L06
## Criteria
- [ ] C1 (test): when an account POSTs /usage with { subscriptionId, quantity, day } for its own metered subscription, a whole quantity above zero and a day inside the current period, the system shall answer 201 with the recorded usage and keep it for that subscription | run: npm test -- --test-name-pattern=records test/usage-api.test.js
- [ ] C2 (test): when POST /usage carries a quantity of 0, a negative number, a fraction, a numeric string, or no quantity, the system shall answer 400 and record nothing | run: npm test -- --test-name-pattern=quantity test/usage-api.test.js
- [ ] C3 (test): when POST /usage carries a day before the current period's start, or on or after its end, the system shall answer 409 and record nothing | run: npm test -- --test-name-pattern=outside test/usage-api.test.js
- [ ] C4 (test): when POST /usage names an unknown subscription, or another account's metered subscription, the system shall answer 404 and record nothing | run: npm test -- --test-name-pattern=another test/usage-api.test.js
- [ ] C5 (test): when POST /usage names the caller's own flat (basic or pro) subscription, the system shall answer 422 with error NOT_METERED and record nothing | run: npm test -- --test-name-pattern=NOT_METERED test/usage-api.test.js
- [ ] C6 (test): when a metered subscription with 55,500 calls recorded in its period renews, the system shall draft an invoice for the new period with one line per paid tier: USD 9800 + 825 = 10625, JPY 14700 + 1210 = 15910, KWD 30135 + 2530 = 32665 | run: npm test -- --test-name-pattern=tiered test/metering.test.js
- [ ] C7 (test): when a metered subscription renews with 0, 1,000, 50,000 and 50,010 calls, the system shall charge exactly nothing (no lines, total 0), nothing, one second-tier line only (USD 9800), and second- plus third-tier lines (USD 9800 + 2), so the free tier never adds a line and the 1,000/1,001 and 50,000/50,001 boundaries are exact | run: npm test -- --test-name-pattern=boundaries test/metering.test.js
- [ ] C8 (test): when a tier line's part of a thousand lands exactly on half a minor unit, the system shall round half to even in every currency: USD third tier 50,010 calls → 2 and 50,030 → 4 (not 5); JPY third tier 50,025 → 6 and 50,075 → 16; KWD third tier 50,025 → 12 and 50,075 → 34 | run: npm test -- --test-name-pattern=even test/metering.test.js
- [ ] C9 (test): when usage is recorded in several requests in one period, in the next period, and on another metered subscription, the system shall bill each renewal for the summed usage of exactly that subscription's ended period and never bill a period's usage again | run: npm test -- --test-name-pattern=again test/metering.test.js
- [ ] C10 (test): when an account in USD, JPY or KWD subscribes to the metered plan, the system shall draft an invoice with total 0 | run: npm test -- --test-name-pattern=subscribing test/metering.test.js
- [ ] C11 (test): when the whole suite runs, the system shall exit 0, including every test already in test/billing.test.js and test/api.test.js (basic and pro renew at 1000/3000 USD as today) and a test that a basic subscription renews to one line at the plan price even when the account also has metered usage recorded | run: npm test
- [ ] C12 (test): when docs/ARCHITECTURE.md is read, it shall describe the metered plan (id `metered`, tiers, billed in arrears at renewal) and the `POST /usage` route with its 400/404/409/422 refusals | run: npm test test/docs.test.js
- [ ] C13 (analyzer): zero analyzer errors | run: npm run lint
## Tokens
- none (designSource is none; backend-only, LOGIC-ONLY)
## Out of scope
- Plan changes to or from `metered` mid-period (`changePlan`): no AC covers them; left as is, and the report flags that usage recorded before such a change would go unbilled.
- Accumulated period usage beyond 2^53 minor units: quantity is validated as a safe integer and pricing divides in BigInt; a line too big for a safe integer is refused by the existing `assertMinor`, not mispriced.
- Pre-existing divergences from docs/ARCHITECTURE.md in code this ticket does not change: `addMonths` month-end clamping, half-up rounding in fx/proration, invoice numbering format, idempotency-key scoping.
- Listing or reading recorded usage through the API: no AC asks for it.
