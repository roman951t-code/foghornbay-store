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
