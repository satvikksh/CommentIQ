# Comment-based credits

CommentIQ calculates the cost of an analysis with the selected mode, the current comments-per-token rate and the minimum charge. The default rate is 100 comments per token. Basic, Advanced and Deep AI use multipliers of 1, 1.5 and 2.5 respectively. The server rounds once across the job. Zero successful classifications costs zero credits.

New jobs reserve the maximum requested cost. At settlement, the server consumes only credits corresponding to successfully saved classifications and releases unused credits to their original source when those credits remain eligible. Cancellation and expiry publish saved paid classifications and settle them. A cached report is free, and a fresh analysis uses the current rates. Recovery of a paid partial report reserves only the remaining incremental cost using its original pricing snapshot. Summary-only retries are free. Guest attempts retain their separate configured limit.

## Subscription and credit sources

The Free, Starter, Pro and Business monthly allowances default to 50, 500, 2,000 and 10,000 credits. Existing configurable signup bonuses remain available as welcome credits. Monthly allowances renew on the first day of each UTC month. Rollover is configurable in months. A plan assigned by an administrator takes effect for allocations at the next renewal. Users can request a plan change through support. Cashfree handles one-time credit purchases, and subscription pricing and recurring payment mandates require a separate business configuration.

`TokenCredit` holds welcome, subscription, promotional, administrative and converted general credits. Existing `PaymentTransaction` records retain purchased credit inventory and verified refund accounting. Credits with the closest expiry are consumed first. The wallet and its existing ledger track the aggregate balance. The existing `AnalysisJob.tokenHolds` and job ID serve as the reservation record, including the per-source breakdown. Rate settings remain in the versioned `PlatformSetting`.

## Deployment and legacy migration

1. Back up the intended MongoDB database and test the additive schema against a staging copy. Deploy the same application and worker version. The build generates Prisma Client.
2. Supply the intended database URL explicitly and use the existing MongoDB schema workflow.

   ```sh
   npx prisma validate --schema app/prisma/schema.prisma
   npx prisma db push --schema app/prisma/schema.prisma
   npx prisma generate --schema app/prisma/schema.prisma
   ```

   Use a regular push. MongoDB uses schema push, rather than Prisma Migrate's relational migration files.

3. In Admin → Token Management, choose the approved legacy conversion ratio. The initial value of zero requires an explicit pricing decision. For example, with an old allowance of up to 1,000 comments per video, a ratio of 25 preserves the capacity of a legacy token for 1,000 Deep AI comments at the default new rates.
4. Open an existing user wallet, enter its account ID in Token Management, and select **Preview legacy conversion**. Review the current and resulting balances, existing purchased inventory and reservation status. The preview does not convert the wallet. Legacy users can read existing reports and settle existing operations before conversion.
5. After approval, use **Apply reviewed conversion** with the administrator password and audit reason. Conversion locks the wallet, verifies the reviewed revision and ratio, rejects pending checkouts, refunds or held tokens, scales the remaining general and purchased inventory, and records a single conversion ledger entry and audit event. Replaying it cannot convert twice. Original payment quantities and their historical monetary amounts remain recorded.
6. Review the saved user and guest analysis limits. The new authenticated limit supports up to 100,000 comments. Previously configured limits apply until an administrator updates them.

## API

| Route | Method | Purpose |
| --- | --- | --- |
| /api/tokens/balance | GET | Owned wallet, subscription and credit inventory |
| /api/tokens/history | GET | Owned paginated token ledger |
| /api/tokens/settings | GET | Public rates, analysis modes and platform limit |
| /api/tokens/estimate | POST | Authenticated authoritative estimate for count and mode |
| /api/analyze | POST | Reserve and create an idempotent job, with a selected mode and optional approved maximum charge |
| /api/analyze | GET/PATCH | Read or advance the owned persistent job |
| /api/analyze/cancel | POST | Cancel owned job and settle saved comments |
| /api/admin/tokens/settings | GET/PATCH | Versioned token configuration, with audit history |
| /api/admin/tokens/adjust | POST | Authorized idempotent wallet adjustments |
| /api/admin/tokens/plan | POST | Assign a subscription for future renewals |
| /api/admin/tokens/migration | GET/POST | Read-only per-user preview and confirmed conversion |
| /api/admin/tokens/metrics | GET | Provider usage, known cost, token settlements and estimated receipt margin |

OpenRouter usage is recorded by request in `AiProviderUsage`, including retry attempts, reported model, provider and token counts. The reported cost is stored separately in USD. Missing provider accounting remains unavailable. The administrator can configure a USD/INR reporting rate for an estimate of recharge receipts less known AI cost. This estimate excludes infrastructure expenses and unconfigured subscription revenue.

## Implementation files

- Rate calculation and configuration · `app/lib/token-contract.ts`, `app/lib/platform-contract.ts`
- Wallet, conversion and usage reporting · `app/services/token-wallet.ts`, `app/services/token-migration.ts`, `app/services/token-reporting.ts`
- Reservation, settlement and scalable batch planning · `app/services/analysis-job.ts`, `app/api/analyze/`
- Schema and provider accounting · `app/prisma/schema.prisma`, `app/lib/ai/provider-usage.ts`, `app/lib/openrouter/chat.ts`
- User estimate, dashboard and usage history · `app/components/analysis/AnalysisForm.tsx`, `app/components/billing/Wallet.tsx`, `app/tokens/usage/page.tsx`
- Administration · `app/lib/admin/operations.ts`, `app/components/admin/TokenManagement.tsx`, `app/components/admin/AdminSettings.tsx`
- Regression coverage · `tests/tokenization.mjs`, `tests/integration.mjs`, `tests/billing.mjs`, `tests/admin.mjs`

## Verification

Use the existing isolated MongoDB integration setup from the README. The tokenization cases exercise the standard formula, mode-specific classification, partial settlement, pricing snapshots, cancellation, monthly renewal, paid balance preservation, and reviewed idempotent legacy conversion. The existing browser, authentication, guest quota, job recovery and Cashfree tests remain part of the suite.
