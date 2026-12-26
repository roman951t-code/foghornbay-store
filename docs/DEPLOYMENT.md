# Build and deployment boundaries

## Preview the optimized build locally

Complete the [local setup](../README.md#run-locally), leave the databases running and stop the development server. Build and serve from the repository root.

```sh
npm run db:generate
npm run build
npm run start
```

Open [the English home page](http://localhost:3000/) and [its Ukrainian counterpart](http://localhost:3000/uk). Browse an available product, change a variant and check the cart. The local application uses a demo exchange rate and simulated fulfillment.

| Probe | What success means |
| --- | --- |
| [Liveness](http://localhost:3000/api/live) | The application can respond |
| [Readiness](http://localhost:3000/api/health) | Required runtime checks, including database access, succeeded |

A process can be alive while its database is unavailable. The [release rehearsal](../tests/e2e/release.ts) tests this distinction on an isolated database and inspects the generated routes and assets.

## Hosting this code

This repository has a verification workflow, no publishing job and no deployment credentials. Hosted paths in [origin configuration](../src/env/origins.ts) use reserved example domains. [Provider validation](../src/env/deployment.ts) demonstrates explicit host, role, stage and TLS checks.

Before adapting the application to a host, define separate origins and databases for each stage. Replace the example [contact destinations](../src/lib/store-contact.ts) and update the corresponding contract tests. Review the email provider, callbacks, privacy text and retention settings. Keep secrets in the host's runtime configuration, use a separate migration role and restrict the application role to its required operations.

Build in a clean environment. Validate both language routes, readiness, authentication and cache policies before exposing any deployment. Database migrations and seeding are explicit operations outside the web build. Keep customer data and live service credentials away from test infrastructure.

## Optional Netlify protection

[Seven edge functions](../netlify/edge-functions) declare 60-second rules per IP and domain. The limits are 150 for search, 45 each for navigation and readiness, 60 for liveness, 180 each for session reads and checkout, and 60 for the selected authentication paths. The [route tests](../tests/integration/edge-limits.test.ts) list all patterns. Admitted requests continue to the application. Google callbacks and sign-out stay outside these rules.

Check the [Netlify post-processing log](https://docs.netlify.com/manage/security/secure-access-to-sites/rate-limiting/) for rejected rules or conflicts before relying on them. A platform refusal may return plain HTTP 429. The checkout client retains its pending key for retry. Application limits still run independently in PostgreSQL. Measure usage separately because burst limits cannot cap overall spending.

## Provider quotas

Use `npm run check:quotas` on the operator machine. It reads only the ignored `.local/quota-usage.json` by default. Use the commands below to enter current dashboard amounts as `used/limit`, for example `210/300`. Enter skips a meter and keeps its existing timestamp. Use team-wide Netlify credits, one Neon project and the whole Resend account. If a dashboard shows remaining credits, subtract them from the allowance first.

```sh
npm run check:quotas -- --record netlify
npm run check:quotas -- --record neon
npm run check:quotas -- --record resend
npm run check:quotas -- --watch
```

The [monitor](../scripts/operations/check-quotas.ts) reports every hour while running. Changes into an alert state ring the terminal bell and request a local notification on macOS. Keep Terminal open and allow notifications. Check each row. A single run returns the highest exit code. Zero means all readings are below 70%, one flags missing or stale data, two means at least 70% and three means at least 90%. Review current usage and expected demand at 70%. At 90% pause optional work and check release headroom. The tool never changes a plan or stops traffic. Refresh readings within 24 hours and daily mail counts after UTC midnight.

For optional provider reads, use `npm run check:quotas -- --live` or add `--watch`. Inject credentials into this process only through an operator-controlled secret manager. Keep them out of the app, builds, the snapshot and command arguments. Configure only the providers you want to query.

- [Netlify credits](https://docs.netlify.com/manage/billing/billing-for-credit-based-plans/monitor-usage-for-credit-based-plans/) and Neon storage use dashboard readings. Update them manually. An unattended watch reports their expiry.
- [Neon project details](https://neon.com/docs/reference/api/projects/get-project) use `QUOTA_NEON_PROJECT` and `QUOTA_NEON_TOKEN`. The compute and transfer figures can lag. Check the console for billing. Confirm the defaults of 100 CU-hours and 5 decimal GB against the project, or set `QUOTA_NEON_CU_HOURS` and `QUOTA_NEON_TRANSFER_GB`. Use separate working directories for separate projects.
- [Resend usage](https://resend.com/docs/api-reference/usage/retrieve-usage) uses `QUOTA_RESEND_TOKEN` for daily and monthly account totals. This API requires full access. Prefer manual entry if a sending-only key is available. Never broaden the storefront key.
- The [reader](../scripts/operations/quotas.ts) uses fixed HTTPS endpoints and refuses redirects. Failed API readings appear as unknown for that poll. Live data stays in memory. No hosted scheduler or notification service is installed.
