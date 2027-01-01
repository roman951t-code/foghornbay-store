# FOGHORNBAY

[![Verify](https://github.com/roman951t-code/foghornbay-store/actions/workflows/verify.yml/badge.svg?branch=main)](https://github.com/roman951t-code/foghornbay-store/actions/workflows/verify.yml)

A full-stack electronics store built with Next.js, React, TypeScript and PostgreSQL. Browse in English or Ukrainian, compare products and place a demo order. The store tracks stock and order history. Payments and shipping are simulated.

[Run locally](#run-locally) · [Code walkthrough](#code-walkthrough) · [Architecture](docs/ARCHITECTURE.md) · [Tests](docs/TESTING.md) · [Performance](docs/PERFORMANCE.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/store_dark.webp">
  <img src="docs/screenshots/store_light.webp" width="100%" alt="FOGHORNBAY home on desktop, Ukrainian product listings on tablet and headphones on a phone">
</picture>

## Explore the store

| Filter the catalog | Choose a variant |
| --- | --- |
| ![Dark catalog with filters and prices](docs/screenshots/wide-catalog.webp) | ![Product detail with a gallery and purchase options](docs/screenshots/wide-product.webp) |
| Narrow results by price, stock and product attributes. Share the filtered URL or switch languages. | Compare photos, check availability for a specific SKU and read reviews in context. |
| **Review the cart** | **Confirm delivery** |
| ![Cart with product quantities and totals](docs/screenshots/book-cart.png) | ![Checkout and order summary in dark mode](docs/screenshots/book-checkout.webp) |
| Change quantities and see how offers affect the total. Guest carts and wishlists carry over at sign-in. | Choose a carrier, review the quote and track the order in your account. Cancelling a pending order restores stock. |

<details>
<summary>Browse on a tablet and search on a phone</summary>

<p align="center">
  <img src="docs/screenshots/tablet-menu.webp" width="55%" alt="Department navigation on a tablet">
  <img src="docs/screenshots/phone-search.webp" width="27%" alt="Live product suggestions on a phone">
</p>
</details>

## Code walkthrough

| Shopper action | How it works | Tests |
| --- | --- | --- |
| Return to a catalog tab | The [session provider](src/components/auth/session-provider.tsx) skips redundant checks while the [catalog](src/components/catalog/offer-refresh.tsx) refreshes prices and availability. | [Session expiry](tests/integration/session-return.test.ts) · [Browser requests](tests/e2e/response-freshness.ts) |
| Compare two models | The [matcher](src/server/catalog/comparison.ts) uses local embeddings to suggest similar products. The [comparison view logic](src/lib/comparison.ts) only calculates a price gap for available offers in the same currency. | [Comparison](tests/integration/comparison.test.ts) |
| Sign in with a guest cart | The [cart service](src/server/cart) merges quantities against current stock and prevents a second account from claiming the same transfer. | [Concurrent transfers](tests/integration/cart-merge.test.ts) |
| Retry checkout after a lost response | [Order placement](src/server/checkout/place-order.ts) uses a serializable transaction and an idempotency key. A retry can recover the original receipt without reserving stock twice. | [Order retries](tests/integration/place-order.test.ts) |

The optional [bilingual search](docs/AI_SEARCH.md) combines keyword matches with BGE-M3 embeddings. Exact names and SKUs skip inference. Try the offline fixture without a provider account.

## Run locally

Use Git, Node.js **24.24.0**, npm **11.21.3** and Docker Compose. Start Docker and keep port 3000 free for the store and 56432 and 56433 for PostgreSQL.

```sh
git clone https://github.com/roman951t-code/foghornbay-store.git
cd foghornbay-store
npm ci --no-audit
npm run env:init
npm run env:check
npm run db:up
npm run db:generate
npm run db:migrate
npm run db:seed
npm run fx:set -- 45.00
npm run dev
```

Open [English](http://localhost:3000/) or [Ukrainian](http://localhost:3000/uk). The exchange rate above is a demo value. Use synthetic contact details. The local test adapter handles sign-in codes without sending email or SMS.

**Try it without signing in.** Open [Pulse Arc headphones](http://localhost:3000/p/pulse-arc) and switch between black and ivory to see how stock affects the purchase controls. Switch languages to see the same product priced in UAH. Then [compare two lamps](docs/AI_SEARCH.md#compare-two-products) and filter out matching specifications.

The quick start loads 42 models and 72 variants. The screenshots show the expanded fixture with 84 models, 133 variants and 175 photos. Run `npm run catalog:review` to inspect it offline. The [browser suite](docs/TESTING.md) loads it into a disposable database.

Stop the development server with Ctrl+C. Run `npm run check:rate-limits` and `npm run verify` for the [CI checks](docs/TESTING.md). Use `npm run db:stop` to stop both databases. On subsequent visits use `npm run db:up` and `npm run dev`. Keep the generated `.env.local` for the existing database volumes.

On macOS or Linux, `./scripts/setup-node.sh` can install the pinned runtime inside this checkout. Use `./scripts/npm.sh` in place of `npm` with that runtime.

## Technology and documentation

| Area | Implementation | Guide |
| --- | --- | --- |
| Rendering | Next.js 16 App Router, React 19, TypeScript, next-intl | [Architecture](docs/ARCHITECTURE.md) |
| Interaction | Tailwind CSS 4, Radix Dialog, Embla, next-themes | [Performance](docs/PERFORMANCE.md) |
| Data | PostgreSQL 18, Prisma 7, node-postgres, SQL migrations | [Database](docs/DATABASE.md) |
| Identity | Better Auth, Zod, optional Google and Resend adapters | [Security](docs/SECURITY.md) |
| Quality | Vitest, Playwright, ESLint, GitHub Actions | [Testing](docs/TESTING.md) |
| Runtime | Node.js, Docker Compose, separate liveness and readiness endpoints | [Deployment](docs/DEPLOYMENT.md) |

The application runs locally without hosting credentials. Contact destinations and hosted origins use reserved examples. CI performs verification only. See the [base](prisma/fixtures/demo/media-sources.json) and [expanded](prisma/fixtures/hosted/media-sources.json) photo records and the [Open Sans license](public/licenses/open-sans.txt).
