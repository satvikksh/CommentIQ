# CommentIQ administration

Open `/adminlogin` on the configured application origin. Successful sign-in opens `/admin/dashboard`. The portal uses one environment-configured administrator identity and has its own eight-hour session. A Better Auth member account cannot sign in to the portal. The old `/admin/billing` URL redirects to Payment Management after administrator sign-in.

## Environment

| Variable | Configuration |
| --- | --- |
| `ADMIN_EMAIL` | Email address for the administrator identity |
| `ADMIN_PASSWORD_HASH` | Preferred credential in production. Use a bcrypt hash at cost 12, ideally in the `bcrypt-base64:` format below |
| `ADMIN_PASSWORD` | Exact password stored as a server-side secret. Supported in development and production when `ADMIN_PASSWORD_HASH` is unset |
| `ADMIN_SESSION_SECRET` | Stable random secret with at least 32 characters. Generate it with `openssl rand -hex 32` |
| `BETTER_AUTH_URL` | Canonical browser origin used to validate administrator mutations. In development, an exact same-origin request on a loopback host is also accepted, so the admin portal works on the active local port |
| `DATABASE_URL` | MongoDB replica-set URI. A replica set is required for transactions |
| `ADMIN_AUTH_DEBUG` | Optional. Set to `true` temporarily to log administrator sign-in stages and boolean results on the server |
| `TRUSTED_IP_HEADER` | Optional client IP header set and overwritten by your trusted reverse proxy |

Administrator passwords have a maximum length of 72 UTF-8 bytes. Generate a bcrypt hash from a password entered in the terminal. This example uses Zsh.

```sh
read -rs 'admin_password?Admin password: '
printf '\n'
printf '%s' "$admin_password" | node --input-type=module -e '
import { hash } from "bcryptjs";
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const password = Buffer.concat(chunks);
if (password.length < 12 || password.length > 72) {
  throw new Error("Use a password between 12 and 72 UTF-8 bytes.");
}
console.log("bcrypt-base64:" + Buffer.from(await hash(password.toString("utf8"), 12)).toString("base64"));
'
unset admin_password
```

Save the output as `ADMIN_PASSWORD_HASH` in `.env.local` for local development or as a server-side variable in Vercel. The encoded format avoids dotenv expansion of dollar signs. If a hash is configured, it takes precedence. A malformed hash returns a server configuration error. When using `ADMIN_PASSWORD`, paste the exact password into Vercel without adding quotation marks or spaces. The application preserves case and whitespace in passwords and trims and lowercases email addresses. Rotating `ADMIN_SESSION_SECRET` invalidates existing administrator cookies. See the [README](../README.md) for provider configuration.

## Vercel rollout and diagnosis

1. In the CommentIQ project, open **Settings → Environment Variables** and select **Production**. Set `ADMIN_EMAIL`, `ADMIN_SESSION_SECRET`, and either `ADMIN_PASSWORD_HASH` or `ADMIN_PASSWORD`. Keep administrator values server-side. Set `BETTER_AUTH_URL` to the exact public HTTPS origin. If you need admin sign-in on a Preview, scope its credentials and `BETTER_AUTH_URL` to that Preview environment and origin. [Vercel environment settings](https://vercel.com/docs/environment-variables/managing-environment-variables)
2. Deploy a revision that contains the fix. If the revision is already deployed and you change the variables, redeploy it from **Deployments**. Vercel applies environment changes to new deployments. [Vercel deployment management](https://vercel.com/docs/deployments/managing-deployments)
3. Open `/adminlogin` on that origin. Verify that a valid login opens `/admin/dashboard`, a refresh keeps the session, and logout returns to `/adminlogin`. An invalid password should return HTTP 401. Missing or invalid credential configuration should return HTTP 503 with `ADMIN_CONFIGURATION`.
4. If login still fails, temporarily set `ADMIN_AUTH_DEBUG=true` for the affected environment and redeploy. Filter the runtime logs for `CommentIQ admin authentication`. The `configuration` stage reports a reason code and variable presence. The `credentials` stage reports whether the email and password matched. The `origin` and `session` stages identify origin rejection and session creation failure. Remove the variable and redeploy after diagnosis. [Vercel runtime logs](https://vercel.com/docs/logs/runtime)

## Database rollout

1. Back up the deployment database and restore a copy to a staging replica set. Set `DATABASE_URL` to the staging connection in the shell before running Prisma.
2. Run the following commands and review the schema output. Repeat against production after verifying the staging rollout.

```sh
npx prisma validate --schema app/prisma/schema.prisma
npx prisma db push --schema app/prisma/schema.prisma
npx prisma generate --schema app/prisma/schema.prisma
npm run build
```

The schema adds `platform_setting`, `platform_version`, `admin_session`, `admin_audit`, `admin_bulk`, `admin_refund`, `announcement`, and `support_ticket` collections. Optional fields on existing users, guest counters, analysis jobs, wallets, ledger entries, and payment orders let legacy records continue to load. If the prior billing schema has yet to be applied, the same push adds its wallet, ledger, payment and capture collections. Restart existing app and analysis worker processes after the rollout so they use the generated client.

## Settings and audit

Platform defaults take effect until the first administrative save. Each save validates the configuration, checks the version, and commits the new settings, history entry and audit entry together. The app reads the current version on new requests. Reload an open form to pick up settings saved elsewhere. Platform Settings shows revision history and supports comparisons, restoration, and restoring an individual section to its defaults. Restoring a version keeps recently added package and category IDs as archived entries where necessary.

New accounts store the welcome grant and its optional expiry at signup and receive the configured monthly subscription allowance. Each new analysis stores its pricing configuration and reserves the estimated cost. Settlement charges for saved successful classifications and releases unused eligible reservations. In-flight jobs retain their saved pricing rules. Guest limits count completed analyses against a database counter tied to a signed browser cookie. See [comment-based credits](tokenization.md) for legacy conversion and plan administration.

Operational controls protect admin APIs independently of page navigation. The admin cookie is HTTP-only and SameSite Strict, with Secure enabled in production. Mutations require the configured origin. Sign-in and password rechecks are rate limited. Bulk credits, payment refunds, settings restores, and changes to AI, feature switches or maintenance require password re-entry. Audit entries include the actor, reason, target, timestamp, request ID, previous and updated values where applicable, and status. The audit log is searchable and exportable.

## Payments, credits and support

- The recharge page reads the current catalog. The server quotes amounts in integer paise. Once an order exists, its amount, package, quantity and checkout preferences come from its saved quote.
- Payment Management can verify an order with Cashfree and inspect the associated credit and refund ledger. A verified Cashfree capture is required to credit purchased tokens. Verified payment webhooks continue during maintenance.
- A refund requires sufficient unspent tokens from the order. CommentIQ holds the eligible tokens while Cashfree verifies the refund. If the initial request times out, use **Retry pending refund request** on the order detail page to reuse the same refund reference. Use **Verify with Cashfree** to refresh a submitted refund. An ambiguous result stays pending until Cashfree confirms it.
- Token Management can add, deduct or grant promotional tokens. Enable promotions before issuing promotional credits. Bulk credits preview a fixed recipient list and total. Large distributions progress automatically in groups of 15 accounts. If a request fails, continue the same batch from its saved progress. Replaying a completed batch cannot issue additional credits.
- Support tickets are visible to their owners and to the administrator. A linked order or analysis must belong to the member creating the ticket. Announcements support placement, start and end times, and account or balance targeting. Content is rendered as text and action links are limited to local paths or HTTPS URLs.

## Verification and provider boundaries

The automated suite uses a disposable MongoDB replica set, the Next.js production server, and local YouTube, OpenRouter and Cashfree fixtures. Optional headless Chrome checks the member and administrator interfaces. Run the checks documented in [Verification](../README.md#verification). The suite accepts an isolated `commentiq_qa` database or a `commentiq_qa_suffix` database. Treat a fixture run as test data. Use a fresh database when an interrupted run leaves test settings behind.

Real Cashfree checkout and refund verification needs merchant sandbox credentials and a reachable HTTPS webhook. OpenRouter's live connection test needs a valid API key and an available model. The Shorts switch checks Shorts links. YouTube does not expose a Shorts flag for standard watch links through the video endpoint used here. Livestream restrictions also check live and upcoming metadata where provided. The guest counter identifies a signed browser session.



## Workspace files

The inventory includes the pending billing files that this change builds on. The ignored `.env.local` file also has the administrator settings.

<details>
<summary>Modified tracked files</summary>

- `README.md`
- `app/(auth)/login/page.tsx`
- `app/(auth)/register/page.tsx`
- `app/ai/page.tsx`
- `app/api/analyze/route.ts`
- `app/api/bookmark/route.ts`
- `app/api/history/[id]/route.ts`
- `app/api/history/route.ts`
- `app/api/report/share/route.ts`
- `app/api/youtube/comments/route.ts`
- `app/api/youtube/video/route.ts`
- `app/bookmarks/page.tsx`
- `app/components/analysis/AnalysisForm.tsx`
- `app/components/analysis/BookmarkedComment.tsx`
- `app/components/analysis/CommentCard.tsx`
- `app/components/analysis/ExportActions.tsx`
- `app/components/analysis/ProgressView.tsx`
- `app/components/analysis/ResultsExplorer.tsx`
- `app/components/auth/AuthForm.tsx`
- `app/components/dashboard/HistoryView.tsx`
- `app/components/layout/Brand.tsx`
- `app/components/layout/Footer.tsx`
- `app/components/layout/Navbar.tsx`
- `app/components/layout/Workbench.tsx`
- `app/components/layout/Workspace.tsx`
- `app/dashboard/page.tsx`
- `app/globals.css`
- `app/history/page.tsx`
- `app/layout.tsx`
- `app/lib/ai/analyzeComments.ts`
- `app/lib/ai/prompt.ts`
- `app/lib/ai/schema.ts`
- `app/lib/analysis-contract.ts`
- `app/lib/anonymousUsage.ts`
- `app/lib/auth/auth.ts`
- `app/lib/auth/server.ts`
- `app/lib/auth/session.ts`
- `app/lib/export-route.ts`
- `app/lib/export.ts`
- `app/lib/openrouter/chat.ts`
- `app/lib/openrouter/client.ts`
- `app/lib/request-policy.ts`
- `app/lib/youtube/getVideo.ts`
- `app/page.tsx`
- `app/prisma/schema.prisma`
- `app/report/[id]/page.tsx`
- `app/reports/page.tsx`
- `app/results/page.tsx`
- `app/services/analysis-job.ts`
- `app/services/dashboard.service.ts`
- `app/services/report.service.ts`
- `app/terms/page.tsx`
- `proxy.ts`
- `tests/browser.mjs`
- `tests/fixtures.mjs`
- `tests/integration.mjs`

</details>

<details>
<summary>New files</summary>

- `app/admin/[section]/[[...detail]]/page.tsx`
- `app/admin/admin.css`
- `app/admin/billing/page.tsx`
- `app/admin/layout.tsx`
- `app/admin/page.tsx`
- `app/adminlogin/page.tsx`
- `app/api/admin/[...resource]/route.ts`
- `app/api/admin/billing/route.ts`
- `app/api/admin/login/route.ts`
- `app/api/admin/logout/route.ts`
- `app/api/admin/session/route.ts`
- `app/api/export/xlsx/route.ts`
- `app/api/payments/create-order/route.ts`
- `app/api/payments/history/route.ts`
- `app/api/payments/verify/route.ts`
- `app/api/payments/webhook/route.ts`
- `app/api/support/route.ts`
- `app/api/tokens/balance/route.ts`
- `app/api/tokens/history/route.ts`
- `app/api/tokens/packages/route.ts`
- `app/components/admin/AdminAnnouncements.tsx`
- `app/components/admin/AdminCharts.tsx`
- `app/components/admin/AdminLogin.tsx`
- `app/components/admin/AdminRecords.tsx`
- `app/components/admin/AdminSectionView.tsx`
- `app/components/admin/AdminSettings.tsx`
- `app/components/admin/AdminShell.tsx`
- `app/components/admin/client.ts`
- `app/components/admin/navigation.ts`
- `app/components/admin/shared.tsx`
- `app/components/billing/BillingHistory.tsx`
- `app/components/billing/Checkout.tsx`
- `app/components/billing/PaymentResult.tsx`
- `app/components/billing/Wallet.tsx`
- `app/components/layout/Announcements.tsx`
- `app/components/support/SupportTickets.tsx`
- `app/lib/admin/catalog.ts`
- `app/lib/admin/csv.ts`
- `app/lib/admin/http.ts`
- `app/lib/admin/operations.ts`
- `app/lib/admin/session.ts`
- `app/lib/billing-contract.ts`
- `app/lib/billing-error.ts`
- `app/lib/billing-http.ts`
- `app/lib/cashfree.ts`
- `app/lib/excel.ts`
- `app/lib/platform-contract.ts`
- `app/lib/recharge-quote.ts`
- `app/recharge/history/page.tsx`
- `app/recharge/page.tsx`
- `app/recharge/result/page.tsx`
- `app/services/admin-audit.ts`
- `app/services/admin-payments.ts`
- `app/services/admin-reporting.ts`
- `app/services/admin-tokens.ts`
- `app/services/admin-users.ts`
- `app/services/billing-history.ts`
- `app/services/cashfree-payments.ts`
- `app/services/platform.ts`
- `app/services/token-wallet.ts`
- `app/support/page.tsx`
- `app/template.tsx`
- `docs/admin.md`
- `tests/admin.mjs`
- `tests/billing.mjs`
- `tests/cashfree-fetch.mjs`

</details>
