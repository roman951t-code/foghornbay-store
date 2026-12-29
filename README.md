# FOGHORNBAY

A bilingual electronics store built with Next.js, TypeScript and PostgreSQL. Search the catalog in English or Ukrainian, compare two products side by side and place a demo order. Cancelling a pending order restores the stock you just reserved.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/store_dark.webp">
  <img src="docs/screenshots/store_light.webp" width="100%" alt="FOGHORNBAY home on desktop, Ukrainian product listings on tablet and headphones on a phone">
</picture>

[Run locally](#run-locally) · [Architecture](docs/ARCHITECTURE.md) · [Tests](docs/TESTING.md) · [Performance](docs/PERFORMANCE.md)

## Explore the store

| Filter the catalog | Choose a variant |
| --- | --- |
| ![Dark catalog with filters and prices](docs/screenshots/wide-catalog.webp) | ![Product detail with a gallery and purchase options](docs/screenshots/wide-product.webp) |
| Narrow results by price, stock and product attributes. Share the filtered URL or switch languages. | Compare photos, check availability for a specific SKU and read reviews in context. |
| **Review the cart** | **Confirm delivery** |
| ![Cart with product quantities and totals](docs/screenshots/book-cart.png) | ![Checkout and order summary in dark mode](docs/screenshots/book-checkout.webp) |
| Change quantities and see how offers affect the total. Guest carts and wishlists carry over at sign-in. | Choose a carrier, review the quote and track the order in your account. Payments and shipping are simulated. |

<details>
<summary>Browse on a tablet and search on a phone</summary>

<p align="center">
  <img src="docs/screenshots/tablet-menu.webp" width="55%" alt="Department navigation on a tablet">
  <img src="docs/screenshots/phone-search.webp" width="27%" alt="Live product suggestions on a phone">
</p>
</details>

## Engineering highlights

- **Checkout under concurrency.** The server rechecks a versioned quote in a serializable transaction. A retry with the same idempotency key can recover the receipt without reserving stock twice. [Order placement](src/server/checkout/place-order.ts)
- **Account continuity.** One-time codes verify profile contact changes. Customers can manage sessions, save a delivery address and reorder available items at current prices. [Identity](src/server/auth) · [Order history](src/server/orders)
- **Bilingual product search.** The optional [hybrid ranker](src/server/catalog/intent/ranking.ts) combines keyword matches and BGE-M3 embeddings. PostgreSQL supplies live availability and prices. Exact names and SKUs skip inference. [Try the offline demo](docs/AI_SEARCH.md)
- **Product comparison.** Hover over a card or focus it with the keyboard to preview specifications. Use the scales on a card or product page to select two models, then open the header scales to compare them. [Local AI matching](docs/AI_SEARCH.md#compare-two-products) runs without an API key.
- **Responsive storefront.** Localized routes, light and dark themes, keyboard controls, reduced motion and responsive product photos share the same components across device sizes. [Catalog components](src/components/catalog)

## Run locally

Use Git, Node.js **24.24.0**, npm **11.21.3** and Docker Compose. Start Docker and run these commands in a fresh checkout. Keep port 3000 free for the store and 56432 and 56433 for PostgreSQL.

```sh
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

The quick start loads 42 models and 72 variants. The screenshots show the expanded fixture with 84 models, 133 variants and 175 photos. Run `npm run catalog:review` to inspect it offline. The [browser suite](docs/TESTING.md) loads it into a disposable database.

Run `npm run verify` for the same checks as CI. Stop the development server with Ctrl+C and use `npm run db:stop` to stop both databases. On subsequent visits use `npm run db:up` and `npm run dev`. Keep the generated `.env.local` for the existing database volumes.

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
