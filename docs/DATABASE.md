# Database

[Prisma models](../prisma/schema.prisma) describe the application data. The [15 SQL migrations](../prisma/migrations) also install database constraints, functions and triggers. Apply the migration history with `npm run db:migrate`. Use `npm run db:status` to check it.

## Local services

[Docker Compose](../compose.yaml) binds PostgreSQL 18.7 to loopback. [Target validation](../scripts/lib/database-target.mjs) checks the hostname, port, role, database and connection options before local tooling can write.

| Purpose | Port | Database | Data |
| --- | --- | --- | --- |
| Development | 56432 | `store_fullstack` | Persistent local demo |
| Integration | 56433 | `store_fullstack_test` | Test schemas |
| Browser journeys | 56433 | `store_e2e_…` | Per-run database |
| Query benchmarks | 56433 | `store_fullstack_perf` | Synthetic catalog |

`npm run db:up` starts both services. `npm run db:stop` keeps their volumes. Initial passwords come from `npm run env:init`. Regenerating the file does not rotate credentials in an existing volume.

## The data model

- A category can have children. A product belongs to a primary category and has translations, photos and SKU variants. Stock and base prices belong to the variant.
- A cart line references a variant. Prices use integer minor units. A manual exchange rate has a version so a quote retains the rate used to calculate it. Use `npm run fx:show` to inspect the current setting.
- The database clock governs the 15-minute quote window. The order stores a snapshot of the purchase. [Pending cancellation](../src/server/orders/cancel.ts) restores stock, voids the demo payment and records an event in a single transaction.

## Optional catalog data

The 15 migrations are sufficient for the standalone store. [Quantity pricing](../src/server/pricing/quantity-offer.ts) uses the demo campaign unless a variant has an explicit quantity offer. Catalog, cart and checkout read the same rule.

The [publication adapter](../src/server/catalog/publication.ts) supports a database with three additional functions. A catalog request calls `store_apply_due()` before reading products. Product pages use `store_product_seo(uuid, text)` for localized metadata. The [photo route](../src/app/local-catalog/[name]/route.ts) reads published JPEGs through `store_product_photo(text)` and prevents caching so a removed photo stops being served.

The standalone seed uses bundled photos and translated product text. It includes no editor or publishing service. The [integration example](../tests/integration/catalog-extensions.test.ts) installs the three functions in a disposable schema and exercises the switch from the base catalog to published data.

## Datasets

[The local seed](../scripts/seed-demo.ts) loads the bilingual base catalog. [The expanded fixture](../prisma/seed/hosted.ts) combines the original data with additional products, photos and offers. `npm run catalog:review` validates its manifest without opening a database. The [read-only availability query](../scripts/operations/demo-availability.sql) describes the expanded fixture. Its expected stock counts apply only at initialization.

The [performance dataset](PERFORMANCE.md) has its own target. Use simulated shoppers and keep test data separate from development.
