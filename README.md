# CommentIQ

CommentIQ turns public YouTube comments into a searchable analysis and audit trail. Each report keeps the original comments returned by YouTube, their available metadata, and the category and sentiment assigned by OpenRouter. The workbench includes history, bookmarks, private saved reports, exports, and account settings.

## Setup

Use Node.js 22.12 or later and a MongoDB replica set. Install the existing dependencies with `npm ci`. The install generates the Prisma client from `app/prisma/schema.prisma`.

Configure the application in `.env.local` or through the deployment environment.

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | MongoDB replica-set connection URL used by Prisma and Better Auth |
| `BETTER_AUTH_SECRET` | A strong, stable secret for auth sessions, guest cookies, and hashed rate-limit keys |
| `BETTER_AUTH_URL` | Canonical application origin, using HTTPS in production |
| `BETTER_AUTH_TRUSTED_ORIGINS` | Optional comma-separated list of additional exact origins, without spaces. Better Auth already trusts `BETTER_AUTH_URL` |
| `YOUTUBE_API_KEY` | YouTube Data API v3 credentials |
| `YOUTUBE_API_BASE_URL` | YouTube Data API v3 base URL, typically `https://www.googleapis.com/youtube/v3` |
| `OPENROUTER_API_KEY` | OpenRouter credentials |
| `OPENROUTER_BASE_URL` | Defaults to `https://openrouter.ai/api/v1` |
| `OPENROUTER_MODEL` | Preferred model ID, for example `openrouter/free` |
| `OPENROUTER_FALLBACK_MODELS` | Optional comma-separated models from the live catalog. Absent and duplicate models are skipped |
| `OPENROUTER_ALLOW_PAID` | Optional explicit opt-in. Leave unset for free models and zero-priced routing |
| `TRUSTED_IP_HEADER` | Use a single-IP header overwritten by your trusted ingress. Set this in production to enable network rate limits. The per-guest and per-account limits apply independently |
| `PASSWORD_RESET_WEBHOOK_URL` | HTTPS email webhook. It receives `email`, `name`, and `resetUrl` in JSON and should acknowledge acceptance with a 2xx response |
| `PASSWORD_RESET_WEBHOOK_SECRET` | Optional Bearer token for the password-reset webhook |
| `ANALYSIS_WORKER_SECRET` | Secret shared by the application and optional background worker |
| `ANALYSIS_WORKER_URL` | Optional worker application origin. Defaults to `BETTER_AUTH_URL` |
| `ANALYSIS_TRANSACTION_TIMEOUT_MS` | Optional MongoDB checkpoint transaction timeout. Defaults to 12,000 ms and accepts 6,000–15,000 ms |
| `REPORT_PDF_FONT` | Optional server-local TTF or OTF path. Choose a font covering the scripts needed by PDF readers |

Run `npm run dev` for local development. For a production process, use `npm run build` followed by `npm start`. The development and build commands generate Prisma Client from `app/prisma/schema.prisma` before launching Next.js. Restart an already-running development process after editing the Prisma schema so it loads the regenerated client.

For local development on port 3001, set `BETTER_AUTH_URL=http://localhost:3001` in `.env.local` and restart with `npm run dev -- --port 3001`. Development also trusts `http://localhost:3000`. In production, set `BETTER_AUTH_URL` to the public HTTPS origin and add other exact origins through `BETTER_AUTH_TRUSTED_ORIGINS` only if needed.

## MongoDB migration

Review the schema on a staging copy and back up the existing database. Prisma uses `db push` for MongoDB. Supply the target connection through the command’s environment because Prisma CLI loads `.env`, while Next.js also loads `.env.local`.

```sh
npx prisma validate --schema app/prisma/schema.prisma
npx prisma db push --schema app/prisma/schema.prisma
npx prisma generate --schema app/prisma/schema.prisma
```

Use the regular push without `--force-reset` or `--accept-data-loss`. This change adds guest usage, analysis jobs, comment bookmarks, and rate-limit buckets. It adds optional columns and indexes to existing collections, including video snapshots, comment metadata, classification coverage, and account terms acceptance. Existing comment and analysis IDs remain valid. New comment row IDs derive from the report ID and the actual YouTube comment ID, so retrying a page or batch cannot insert a duplicate into that report. Prior reports keep the classifications they already stored, and any missing labels appear as unclassified.

On MongoDB 5.1 or later, enable expiry on the new rate-limit index after pushing the schema. This removes only expired request counter buckets.

```javascript
db.runCommand({
  collMod: "request_limit",
  index: { keyPattern: { expiresAt: 1 }, expireAfterSeconds: 0 }
})
```

[MongoDB TTL index documentation](https://www.mongodb.com/docs/manual/core/index-ttl/)

## Cashfree billing

By default, one token covers 100 Basic comments. Advanced and Deep AI multiply the rate by 1.5 and 2.5. New analyses reserve the requested cost and settle against saved successful classifications. The Free plan allocates 50 monthly tokens, configurable welcome bonuses remain supported, and guests can complete five analyses. Purchased tokens have no expiry. Review the [tokenization and legacy wallet conversion guide](docs/tokenization.md) before deploying to an existing database.

| Package | Tokens | Price |
| --- | ---: | ---: |
| Starter | 200 | ₹50 |
| Standard | 500 | ₹125 |
| Professional | 1,000 | ₹250 |
| Custom | Whole tokens within configured bounds | ₹0.25 per token |

### Configuration

Use the deployment environment or `.env.local`. Store Cashfree credentials on the server.

| Variable | Value |
| --- | --- |
| `CASHFREE_APP_ID` | Payment Gateway App ID for the selected Cashfree environment |
| `CASHFREE_SECRET_KEY` | Payment Gateway secret key for that environment. The server also uses it to authenticate webhooks |
| `CASHFREE_ENV` | `sandbox` by default. Use `production` only with live credentials after sandbox verification |
| `CASHFREE_API_VERSION` | Defaults to `2026-01-01`. The integration also accepts `2025-01-01` |
| `NEXT_PUBLIC_APP_URL` | Site origin used for payment returns. The local default is `http://localhost:3001`. Use the public HTTPS site origin in production |
| `CASHFREE_WEBHOOK_URL` | Optional public HTTPS URL for Cashfree notifications. For an HTTPS application origin, defaults to `/api/payments/webhook` on that origin |
| `RECHARGE_MIN_TOKENS` and `RECHARGE_MAX_TOKENS` | Initial defaults of 4 and 100,000 before an administrator saves platform settings |
| `CASHFREE_MIN_AMOUNT_PAISE` and `CASHFREE_MAX_AMOUNT_PAISE` | Defaults are 100 and 2,500,000. Set the merchant-specific bounds for your enabled Cashfree modes. The INR minimum is ₹1 |

Keep the Better Auth origin aligned with the actual browser host when testing through a temporary HTTPS hostname. The checkout captures a customer mobile number for Cashfree. The app clears the customer fields used for order retries when it reconciles order creation or closure. Payment instrument data stays on the Cashfree checkout.

### Database rollout

Follow the [MongoDB migration](#mongodb-migration) commands on a staging copy first. The billing schema creates `token_wallet`, `token_transaction`, `payment_transaction`, and `cashfree_capture` and adds two optional reservation fields to analysis jobs. It leaves existing users, analyses, and guest counters in place.

Wallet creation and the welcome entry commit together. Existing accounts are migrated on their first wallet access, using the same operation as signup. The unique wallet and welcome-ledger keys prevent a second grant. Jobs started before rollout and jobs transferred from a guest session settle under the original rules.

Each paid job reserves the estimated comment-based cost atomically with enqueueing. Completed, partial, cancelled and expired jobs settle the cost of successfully analyzed comments available to the owner and release unused eligible reservations. Completely failed jobs consume zero credits. Cached reports and idempotent replays incur no extra deduction. Unstarted or abandoned reservations expire through the existing journaled worker or when that account next checks its balance or starts an analysis.

### Merchant Dashboard and sandbox

1. In the Cashfree Merchant Dashboard, switch to Sandbox and generate Payment Gateway keys. Enter the matching keys in the server environment. Enable the payment methods you intend to test and configure the merchant to absorb any Cashfree charges so the customer pays the listed INR amount.
2. Allowlist the browser return domain and use a publicly reachable HTTPS staging host or tunnel for the callback. In **Developers → Webhooks**, register `https://YOUR_HOST/api/payments/webhook` and select payment success, failed, user-dropped, refund, and automatic refund notifications available for the account. Confirm delivery in Cashfree’s webhook logs. [Hosted checkout](https://www.cashfree.com/docs/payments/online/web/redirect) · [Webhook configuration](https://www.cashfree.com/docs/payments/online/webhooks/overview)
3. Open `/recharge` as a signed-in user. Check the displayed price, enter a mobile number, and complete a successful sandbox payment using Cashfree’s test data. Confirm the provider order ID, amount, wallet increment, and ledger entry. Reload, replay the notification in the sandbox dashboard, and confirm the credit appears only once. [Cashfree sandbox test data](https://www.cashfree.com/docs/payments/online/resources/sandbox-environment)
4. Repeat with a declined or cancelled attempt, an expired order, and a refund. Confirm that an unpaid attempt grants zero tokens, that pending checkout can reopen its existing order, and that a successful refund reverses only eligible unused tokens from that purchase.
5. After a successful end-to-end sandbox run, activate the production merchant account, approve the production domain, configure live webhooks, set the HTTPS origins and matching production credentials, then set `CASHFREE_ENV=production`. Keep sandbox and live orders in separate databases or deployments. [Cashfree domain allowlisting](https://www.cashfree.com/docs/payments/online/go-live/whitelist)

### Billing verification

The integration suite uses a loopback Cashfree provider fixture and a disposable MongoDB replica set. With the optional Chrome run, it also substitutes the checkout script to verify that CommentIQ supplies the correct session, sandbox mode, and return flow. This suite can verify application behavior and database invariants before a merchant account is available. Live sandbox checkout and webhook delivery must also pass with merchant credentials before production activation.

### Reconciliation, refunds, and administration

The app calculates the order price in integer paise and persists it before calling Cashfree. Retries reuse the merchant order ID and Cashfree idempotency key. One active checkout per wallet prevents separate open charges from repeated clicks. If Cashfree is still processing the order, the customer can resume it or wait for it to expire. The default checkout lifetime is 30 minutes.

The result page polls at most seven times per check. A verified webhook or a manual check can reconcile the order later. The webhook authenticates the exact raw request bytes and timestamp. Both the webhook and the result page confirm the order owner, captured payment, currency, and exact amount through Cashfree before an atomic wallet credit. The Cashfree payment identity and the ledger entry are unique. [Create Order API](https://www.cashfree.com/docs/api-reference/payments/latest/orders/create-order) · [Webhook signatures](https://www.cashfree.com/docs/payments/online/webhooks/signature-verification)

Customers can open a support ticket with their order ID. Administrators can verify orders and request eligible refunds through Cashfree from Payment Management. Refunds apply to unused tokens from the original order in proportion to its saved amount. When Cashfree confirms a refund, a token held by an analysis can be recovered if the reservation is subsequently released. The order detail shows any unrecovered quantity.

## Administration

Use [the admin setup and database rollout guide](docs/admin.md) to configure `/adminlogin`. The dashboard manages settings, accounts, analysis, recharge, support and audit history. Member-facing payment details are available under `/recharge/history`.

## How reports and quota work

- Guests receive a signed HTTP-only browser cookie. MongoDB stores the counter and reservations. An atomic transaction reserves a slot and creates the idempotent job. An analysis consumes a slot only when collection has finished and every fetched comment has valid labels for the enabled classification features. Failed jobs and incomplete classifications release it. A separate summary failure leaves the classified report available.
- Signing up or logging in transfers eligible guest reports and active jobs to that account. Subsequent analyses are saved to its private history and subject to service rate limits. Signing out preserves the browser’s guest quota. Saved-report links open for the owning account.
- Each YouTube page and AI batch is checkpointed. Classification labels and the batch cursor commit in the same MongoDB transaction. The progress page reads the job with GET and advances it with PATCH when the stored retry or lease window ends. Active jobs return HTTP 202. Run `npm run worker` alongside the app to keep progressing jobs when the browser closes. Interrupted steps can resume when their lease expires. Jobs time out after the configured period, which defaults to 24 hours, and release eligible reservations.
- YouTube metadata and comments retain separate public, fetched, and classified counts. The reply option includes publicly available replies within the same selected comment limit. OpenRouter receives comment IDs and text, with classifications validated and joined by ID. One primary category and independent sentiment are recorded per classified comment. Remaining rows stay available under Unclassified.
- Counts come from the database. Summaries use the stored totals and evidence from every successfully classified comment. Partial classifications and failed summaries can be retried from the report without a wallet charge or guest attempt. [Classification and recovery guide](docs/classification.md) The explorer uses database pagination, independent filters, search by text or author, and stable sorting. CSV, Excel and JSON preserve multilingual text. CSV output prefixes spreadsheet-formula cells. PDF uses the configured font’s character coverage.

## Verification

```sh
npm run lint
npm run typecheck
npm run build
```

The integration suite uses a disposable loopback MongoDB replica set with the database name `commentiq_qa`. Push the schema to that test database and run the production build before starting the suite. Provide its connection string via `COMMENTIQ_TEST_DATABASE_URL`. Optionally set `COMMENTIQ_TEST_CHROME` to your Chrome executable to run the browser checks. The suite starts its own test application and provider fixtures and uses unique account and job IDs.

For MongoDB timeout and rollback tests, start the disposable replica set with `--setParameter enableTestCommands=1` and run the suite with `COMMENTIQ_TEST_MONGO_FAULTS=1`.

```sh
COMMENTIQ_TEST_DATABASE_URL='mongodb://127.0.0.1:27971/commentiq_qa?replicaSet=commentiqQa' \
  npm run test:integration
```

The tests exercise credential validation, sessions, account ownership, password-reset delivery through the test webhook, reset token consumption, guest reservations, retries, claim on signup, 10/50/100/500/1,000 comment workloads, replies, deduplication, multilingual text, category and sentiment filters, bookmarks, exports, and deletion. With Chrome configured, the suite also checks desktop, tablet, and phone layouts, theme persistence, the guest-quota dialog, filter controls, and workspace navigation.

The rebuild passed lint, TypeScript, Prisma validation, the production build, and the integration suite on a temporary MongoDB replica set. Chrome checks passed at desktop, tablet, and mobile widths down to 320 pixels. Provider responses were controlled in the integration suite. The live YouTube check is recorded below.

## Issues addressed

- Missing model labels silently counted as neutral and category counts had no reliable mapping back to the original comments.
- Guest analyses were temporary, cookie-based counts could race, and routing blocked guest processing and results pages.
- The processing page showed estimated progress, input options did not drive analysis, and historical results omitted comment category filters.
- Model response errors could leak provider details. Model selection now checks availability and pricing before use.
- Registration used generated IDs that MongoDB rejected. Better Auth now lets Prisma issue the existing ObjectId format.
- Password reset could appear successful without a configured mail provider. Reset now requires a working webhook and revokes old sessions after a successful update.
- PDF report content used colors that were difficult to read and font assets failed under Turbopack. Exports now include the matching original comments.
- Several navigation destinations were dead ends. Account analytics, notifications, reports, profiles, and bookmarks now have working routes.

## Deployment status

The supplied YouTube key returned HTTP 200 for live video metadata and a page of ten unique public comments with a continuation token. The classification guide describes the OpenRouter checks and configuration for deployment. Configure the password-reset email webhook for delivery in its environment. [Classification verification and rollout](docs/classification.md)

Guest cookies identify a browser session. Clearing them or using another device creates a separate guest session. PDF Unicode display depends on font support. Report-ready notifications currently appear in the app. The existing email notifications preference is stored for deployments that add email delivery.

## Original rebuild file inventory

The removed files were superseded by the rebuilt analysis, navigation, and dashboard flows, or were empty scaffolding.

<details>
<summary>Modified files (48)</summary>

- `README.md`
- `app/(auth)/forgot-password/page.tsx`
- `app/(auth)/login/page.tsx`
- `app/(auth)/register/page.tsx`
- `app/(auth)/reset-password/page.tsx`
- `app/analyze/page.tsx`
- `app/api/analyze/route.ts`
- `app/api/bookmark/route.ts`
- `app/api/dashboard/route.ts`
- `app/api/export/csv/route.ts`
- `app/api/export/json/route.ts`
- `app/api/export/pdf/route.ts`
- `app/api/history/[id]/route.ts`
- `app/api/history/route.ts`
- `app/api/profile/route.ts`
- `app/api/report/share/route.ts`
- `app/api/settings/route.ts`
- `app/api/youtube/comments/route.ts`
- `app/api/youtube/video/route.ts`
- `app/components/analysis/ExportActions.tsx`
- `app/components/layout/Footer.tsx`
- `app/components/layout/Navbar.tsx`
- `app/dashboard/page.tsx`
- `app/globals.css`
- `app/history/page.tsx`
- `app/layout.tsx`
- `app/lib/ai/analyzeComments.ts`
- `app/lib/ai/prompt.ts`
- `app/lib/ai/schema.ts`
- `app/lib/anonymousUsage.ts`
- `app/lib/auth/auth.ts`
- `app/lib/auth/client.ts`
- `app/lib/auth/server.ts`
- `app/lib/export.ts`
- `app/lib/openrouter/chat.ts`
- `app/lib/openrouter/client.ts`
- `app/lib/youtube/client.ts`
- `app/lib/youtube/extractVideoId.ts`
- `app/lib/youtube/getComments.ts`
- `app/lib/youtube/getVideo.ts`
- `app/page.tsx`
- `app/prisma/schema.prisma`
- `app/processing/page.tsx`
- `app/results/page.tsx`
- `app/services/youtube.service.ts`
- `app/settings/page.tsx`
- `next.config.ts`
- `package.json`

</details>

<details>
<summary>Added files (45)</summary>

- `app/(auth)/layout.tsx`
- `app/ai/page.tsx`
- `app/bookmarks/page.tsx`
- `app/components/analysis/AnalysisForm.tsx`
- `app/components/analysis/BookmarkedComment.tsx`
- `app/components/analysis/CommentCard.tsx`
- `app/components/analysis/ProgressView.tsx`
- `app/components/analysis/ResultsExplorer.tsx`
- `app/components/auth/AuthForm.tsx`
- `app/components/dashboard/HistoryView.tsx`
- `app/components/dashboard/MarkRead.tsx`
- `app/components/dashboard/ProfileForm.tsx`
- `app/components/dashboard/ReportCharts.tsx`
- `app/components/dashboard/SettingsForm.tsx`
- `app/components/layout/Brand.tsx`
- `app/components/layout/ThemeControl.tsx`
- `app/components/layout/Workbench.tsx`
- `app/components/layout/Workspace.tsx`
- `app/dashboard/account/page.tsx`
- `app/dashboard/analytics/page.tsx`
- `app/dashboard/notifications/page.tsx`
- `app/dashboard/reports/page.tsx`
- `app/error.tsx`
- `app/lib/analysis-contract.ts`
- `app/lib/auth/report-owner.ts`
- `app/lib/auth/validation.ts`
- `app/lib/category-label.ts`
- `app/lib/export-route.ts`
- `app/lib/preferences.ts`
- `app/lib/request-policy.ts`
- `app/lib/server-theme.ts`
- `app/lib/theme.ts`
- `app/profile/page.tsx`
- `app/report/[id]/page.tsx`
- `app/reports/page.tsx`
- `app/results/loading.tsx`
- `app/services/analysis-job.ts`
- `app/services/dashboard.service.ts`
- `app/services/report.service.ts`
- `app/terms/page.tsx`
- `proxy.ts`
- `scripts/analysis-worker.mjs`
- `tests/browser.mjs`
- `tests/fixtures.mjs`
- `tests/integration.mjs`

</details>

<details>
<summary>Removed files (61)</summary>

- `app/ai/clustering.ts`
- `app/ai/embeddings.ts`
- `app/ai/sentiment.ts`
- `app/ai/summary.ts`
- `app/components/analysis/AnalysisOptions.tsx`
- `app/components/analysis/AnalysisProgress.tsx`
- `app/components/analysis/AnalysisSummary.tsx`
- `app/components/analysis/AnalyzeButton.tsx`
- `app/components/analysis/AnalyzeHeader.tsx`
- `app/components/analysis/CategoryCard.tsx`
- `app/components/analysis/CategoryGrid.tsx`
- `app/components/analysis/CommentList.tsx`
- `app/components/analysis/CommentsTable.tsx`
- `app/components/analysis/ProcessingStatus.tsx`
- `app/components/analysis/ProgressCard.tsx`
- `app/components/analysis/SentimentCommentSections.tsx`
- `app/components/analysis/SummaryCard.tsx`
- `app/components/analysis/UrlInput.tsx`
- `app/components/analysis/VideoCard.tsx`
- `app/components/analysis/VideoPreview.tsx`
- `app/components/dashboard/AIInsights.tsx`
- `app/components/dashboard/ActivityFeed.tsx`
- `app/components/dashboard/AnalysisChart.tsx`
- `app/components/dashboard/CategoryChart.tsx`
- `app/components/dashboard/DashboardHeader.tsx`
- `app/components/dashboard/EmptyState.tsx`
- `app/components/dashboard/ErrorState.tsx`
- `app/components/dashboard/LoadingSkeleton.tsx`
- `app/components/dashboard/MobileSidebar.tsx`
- `app/components/dashboard/Notifications.tsx`
- `app/components/dashboard/QuickActions.tsx`
- `app/components/dashboard/RecentAnalysis.tsx`
- `app/components/dashboard/RecentComments.tsx`
- `app/components/dashboard/SentimentChart.tsx`
- `app/components/dashboard/Sidebar.tsx`
- `app/components/dashboard/StatsCards.tsx`
- `app/components/dashboard/TopCategories.tsx`
- `app/components/dashboard/TopNavbar.tsx`
- `app/components/dashboard/UserProfile.tsx`
- `app/components/dashboard/WelcomeBanner.tsx`
- `app/components/home/CTA.tsx`
- `app/components/home/FAQ.tsx`
- `app/components/home/Features.tsx`
- `app/components/home/Hero.tsx`
- `app/components/home/HowItWorks.tsx`
- `app/components/layout/Container.tsx`
- `app/components/layout/DashboardLayout.tsx`
- `app/components/layout/Sidebar.tsx`
- `app/lib/ai.ts`
- `app/lib/ai/mergeResults.ts`
- `app/lib/auth.ts`
- `app/lib/db.ts`
- `app/lib/utils/chunkArray.ts`
- `app/lib/youtube.ts`
- `app/services/analysis.service.ts`
- `app/services/comment.service.ts`
- `app/types/analysis.ts`
- `app/types/api.ts`
- `app/types/comment.ts`
- `app/types/youtube.ts`
- `middleware.ts`

</details>

## Billing file inventory

Local configuration also updates the ignored `.env.local` file with empty credential fields and sandbox defaults.

<details>
<summary>Modified repository files (17)</summary>

- `README.md`
- `app/api/analyze/route.ts`
- `app/components/analysis/AnalysisForm.tsx`
- `app/components/analysis/ProgressView.tsx`
- `app/components/layout/Navbar.tsx`
- `app/components/layout/Workbench.tsx`
- `app/components/layout/Workspace.tsx`
- `app/dashboard/page.tsx`
- `app/globals.css`
- `app/lib/auth/auth.ts`
- `app/lib/request-policy.ts`
- `app/prisma/schema.prisma`
- `app/services/analysis-job.ts`
- `proxy.ts`
- `tests/browser.mjs`
- `tests/fixtures.mjs`
- `tests/integration.mjs`

</details>

<details>
<summary>New repository files (26)</summary>

- `app/admin/billing/page.tsx`
- `app/api/admin/billing/route.ts`
- `app/api/payments/create-order/route.ts`
- `app/api/payments/history/route.ts`
- `app/api/payments/verify/route.ts`
- `app/api/payments/webhook/route.ts`
- `app/api/tokens/balance/route.ts`
- `app/api/tokens/history/route.ts`
- `app/api/tokens/packages/route.ts`
- `app/components/billing/AdminActions.tsx`
- `app/components/billing/BillingHistory.tsx`
- `app/components/billing/Checkout.tsx`
- `app/components/billing/PaymentResult.tsx`
- `app/components/billing/Wallet.tsx`
- `app/lib/billing-contract.ts`
- `app/lib/billing-error.ts`
- `app/lib/billing-http.ts`
- `app/lib/cashfree.ts`
- `app/recharge/history/page.tsx`
- `app/recharge/page.tsx`
- `app/recharge/result/page.tsx`
- `app/services/billing-history.ts`
- `app/services/cashfree-payments.ts`
- `app/services/token-wallet.ts`
- `tests/billing.mjs`
- `tests/cashfree-fetch.mjs`

</details>
