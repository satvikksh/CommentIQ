# Comment classification and summaries

## Findings

Affected jobs in the configured database had collected up to 100 comments and stored zero classifications. They recorded OpenRouter credential rejections or responses with no final answer. The job progress endpoint labeled incomplete runs as completed. The previous summary also used only four highly liked samples per category, so it could miss material from the rest of the report.

The current OpenRouter key passed the official key check. In a controlled run against OpenRouter, the free router returned no usable answer for some batches. The configured free fallback recovered those batches. A separate live attempt received HTTP 401 and left a partial report. Retrying that same report on the final build classified all 10 synthetic comments, generated a summary based on all 10, and preserved the guest allowance. Check the server environment if a deployment continues to record credential errors. [OpenRouter error handling](https://openrouter.ai/docs/api_reference/errors-and-debugging)

## How the pipeline works

1. Fetch and deduplicate YouTube comments. Store their original text and identifiers with the report. A new analysis snapshots its platform rules. A retry uses the current AI and category settings.
2. Resolve the configured models against the OpenRouter catalog. Use the configured primary first and move to verified fallbacks when appropriate. Reuse a successful fallback for later batches in the same job. The free-only policy checks catalog pricing and sends a zero-price provider ceiling. [OpenRouter model catalog](https://openrouter.ai/docs/api/api-reference/models/get-models)
3. Plan batches from the comment sizes, model context, completion budget and admin batch size. Use structured output where supported. The classification prompt treats comments as untrusted input and asks for one enabled category ID and an independent sentiment per original ID. [Classification and summary prompts](../app/lib/ai/prompt.ts) · [OpenRouter structured outputs](https://openrouter.ai/blog/tutorials/structured-output-llm/)
4. Validate IDs, deduplicate returned rows, normalize category and sentiment casing, and keep only valid classifications. Retry unresolved IDs. Shrink batches after truncation or an unusable answer and honor provider retry delays. The database retains all fetched comments and the job reports partial coverage when retries are exhausted.
5. Compute category counts, sentiment counts and coverage from stored comments. Small reports send their entire set of classified comments to the summary model. Larger reports produce evidence digests across the entire set and consolidate them. The report records how many comments supplied evidence and shows incomplete coverage. The model sees original text and evidence; the displayed statistics come from the database.

## Recover an existing report

Open the report from the owning account or original guest session. **Retry unclassified comments** processes the unresolved comments already stored for that report. **Retry AI summary** and **Rebuild AI summary** regenerate the summary independently for Deep AI reports. The work resumes through the existing progress page or analysis worker and updates the same report. Paid classification recovery uses the original rate snapshot and reserves only the incremental cost of additional successful classifications. Summary-only recovery and guest recovery do not consume additional credits or guest attempts.

The current feature switches and account restrictions apply when starting a recovery. A partial report keeps its original collection warning if the YouTube fetch ended early.

## Deployment

The Prisma schema adds optional fields for recovery, summary checkpoints, model selection, retry details, and the last successful checkpoint. Historical comments and reports remain readable.

Follow the existing MongoDB rollout instructions to apply the additive schema to staging and then your intended deployment database. Regenerate Prisma Client and redeploy the app and worker with the same schema. [MongoDB migration](../README.md#mongodb-migration)

Keep `OPENROUTER_API_KEY` in the server environment. If a deployed job reports HTTP 401, verify the deployment's key with OpenRouter and redeploy after correcting it. Check model availability in **Admin → AI Configuration**. Set `ANALYSIS_DEBUG=true` temporarily for server logs showing model selection, batch progress, missing classification counts, retry causes, coverage, and summary status. Logs omit API keys, original comment text, and provider response bodies. Free models can still rate-limit large workloads.

The analysis route declares a 60-second Vercel function duration. Each invocation advances one step. Keep that duration available in the deployment and use a MongoDB replica set or Atlas for Prisma transactions. The checkpoint timeout defaults to 12 seconds. Adjust it within the documented range only if database latency warrants it. The OpenRouter catalog fetch is capped at eight seconds. AI completions use the admin-configured timeout.

When OpenRouter sends a quota reset or retry delay, the job saves that time and remains recoverable across browser refreshes and server instances. If the provider window extends past the job deadline, the report retains saved comments and can be retried from the report when the quota resets. A database transaction timeout returns HTTP 503 with `DATABASE_TRANSACTION_TIMEOUT` and `Retry-After`. Its classifications and cursor roll back together.

### Prisma validation failures

The affected development process had loaded Prisma Client before the optional checkpoint fields were generated. The first `analysisJob.updateMany()` in the `validating` checkpoint rejected `retryIssue`. The generated client on disk already matched the schema. Restarting the process loaded it. The fix uses the existing MongoDB schema and needs no migration.

`npm run dev` and `npm run build` now generate Prisma Client before Next.js starts. Use `npm run build` as the Vercel build command if the deployment has a custom override.

A Prisma validation failure pauses the job at its saved stage and returns HTTP 500 with `PRISMA_VALIDATION_ERROR`. Reading the paused job returns HTTP 200 with an option for the owner to resume it. The worker leaves it paused until a manual resume or expiry. A resumed job uses its existing reservation. Cancellation or expiry releases that reservation. Server logs include the rejected field when available, the model and operation, argument types, the Prisma client version and stack locations. Query values stay out of the log.

## Modified files

- Pipeline and access · `app/services/analysis-job.ts`, `app/services/report.service.ts`, `app/api/analyze/route.ts`, `app/api/analyze/recovery/route.ts`, `app/lib/analysis-database.ts`, `app/prisma/schema.prisma`, `scripts/analysis-worker.mjs`, `package.json`
- YouTube fields · `app/lib/youtube/getComments.ts`, `app/lib/youtube/getVideo.ts`, `app/services/youtube.service.ts`
- OpenRouter and NLP · `app/lib/openrouter/chat.ts`, `app/lib/openrouter/client.ts`, `app/lib/ai/analyzeComments.ts`, `app/lib/ai/prompt.ts`, `app/lib/ai/schema.ts`, `app/lib/ai/diagnostics.ts`
- Results and progress · `app/results/page.tsx`, `app/components/analysis/ResultsExplorer.tsx`, `app/components/analysis/RetryAnalysis.tsx`, `app/components/analysis/ProgressView.tsx`, `app/lib/analysis-contract.ts`, `app/lib/category-label.ts`
- Verification · `tests/fixtures.mjs`, `tests/integration.mjs`, `tests/billing.mjs`, `tests/prisma-validation-fault.mjs`
- Documentation · `README.md`, `docs/classification.md`

