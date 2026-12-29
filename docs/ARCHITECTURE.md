# Architecture

The storefront and backend share one Next.js App Router application. Server components read public data and render the first page. Client components handle gestures, dialogs, filters, cart feedback and session changes. PostgreSQL holds the authoritative catalog, customer and order data.

## Follow a request

1. [Routing](../src/i18n/routing.ts) maps English to the root and Ukrainian to `/uk`. [The proxy](../src/proxy.ts) handles redirects and route policies. Interface messages live in [messages](../messages). Product and article translations live in the database.
2. [Catalog queries](../src/server/catalog) select published translations and available variants. The menu reads product counts, example links and representative photos together. A category with no direct products can use a descendant's photo.
3. [Product cards](../src/components/catalog/product-card.tsx) receive a compact view of each item. Choosing an option identifies the SKU used for pricing and inventory. [Cart services](../src/server/cart) reconcile guest and account state.
4. [Pricing](../src/server/pricing) computes discounts and currency totals. [Checkout](../src/server/checkout) binds the shopper's confirmed choices to a quote. The browser can request a new quote when the cart changes.
5. [Order history](../src/server/orders) reads the captured order details. Reordering checks today's availability and opens the cart for review.

## Returning to the catalog

The [return listener](../src/lib/catalog-return.ts) groups window focus, visibility and history events into one refresh per frame. Open comparisons reload current offers, and [catalog pages](../src/components/catalog/offer-refresh.tsx) drop cached trees and suggestions. Checkout keeps its draft. Returning to a search clears old AI results without resubmitting the query.

## A checkout retry

A shopper submits an order and loses the connection before seeing the receipt. [Order placement](../src/server/checkout/place-order.ts) checks the idempotency key and quote ownership. A successful replay returns the saved result. [The transaction wrapper](../src/server/checkout/transaction.ts) retries selected database conflicts up to three attempts. The [integration suite](../tests/integration/place-order.test.ts) exercises competing requests.

## Boundaries

The browser never needs a database connection. [Server modules](../src/server) own persistence and provider calls. [Shared code](../src/lib) contains formatting, input schemas and calculations that both sides can use. The [database guide](DATABASE.md) covers durable constraints and the [security guide](SECURITY.md) covers session and provider boundaries.
