# Performance

## What reaches the browser first

The server starts the category and promotion reads after applying any due catalog changes. It sends the banner and promotional products in the initial HTML. React streams the remaining collections as soon as their data is ready. Their product links and prices render on the server. Each lower row loads its photos when it comes within 600 CSS pixels of the viewport or receives keyboard focus.

The [home query](../src/server/content/public-content.ts) reads one exchange rate for the Ukrainian page and uses the same database snapshot for all rows. The [listing query](../src/server/catalog/listing.ts) skips filter totals for these rows and fetches each variant's quantity offer with its price. Later visits read fresh prices and inventory. A request without cookies or an authorization header skips session initialization.

## Navigation requests

When a shopper returns to a public catalog tab, the [session provider](../src/components/auth/session-provider.tsx) can skip a repeat check for five minutes for guests or one minute for signed-in shoppers. The window starts at the last successful check. This requires cross-tab notifications. Sign-in, sign-out, expiry and restoring a page from browser history trigger fresh checks. The server still authorizes each private request.

[Localized links](../src/i18n/navigation.ts) default to loading destinations on navigation. This keeps a visible menu from fetching every linked page. A cold click can take longer. The [catalog browser test](../tests/e2e/hosted-catalog.ts) checks for speculative route requests.

## Follow the first image

The [home page](../src/app/%5Blocale%5D/page.tsx) preloads its first promotion. [StoreImage](../src/components/ui/store-image.tsx) assigns high priority to the image and its matching preload. The first three slides cover the widest starting layout. Later promotion photos mount as they approach the viewport. Secondary card photos wait for a pointer, drag or focus inside that gallery. Empty slide boxes keep the same dimensions for keyboard and touch navigation. Product title, review and collection links skip speculative route requests. A static background occupies the image area during loading. A decoded photo can appear before hydration.

The [card photo](../src/components/catalog/card-photo.tsx) uses the browser's rendered slot width when supported and supplies a fallback for one-column phones and capped cards. The [image configuration](../next.config.ts) includes 300 and 600 pixel candidates for the card grid. The full product gallery keeps its own sizes and quality.

## Follow a database read

[Category navigation](../src/server/catalog/category-tree.ts) groups published products by category, ranks localized examples and chooses a photo independently. This keeps a category's count correct when a product has several photos or none. The server rolls direct groups up into the tree. The [public home query](../src/server/content/public-content.ts) reads shared collection cards once and restores editorial order.

## A slow first connection

The [catalog pool](../src/server/db/catalog-pool.ts) gives catalog preparation one more chance to acquire a client after a transient connection failure. Each attempt has a five-second timeout. A full pool, invalid credentials and certificate errors do not trigger a retry. The pool never repeats a statement that reached PostgreSQL. This matters because the first catalog request can publish a scheduled product.

If the database remains unreachable, the home page offers a reload and a catalog link in the current language. It displays no cached offers or stock. A successful HTTP response can therefore contain recovery controls. The [connection tests](../tests/integration/catalog-connection.test.ts) cover a stalled handshake, request isolation and protection against replay. The server logs recovery and failure codes under `store-availability` without extra network requests.

## Reuse catalog data in a browser tab

The [catalog cache](../src/lib/catalog-cache.ts) stores two public category trees for up to 60 seconds and 20 suggestion results for up to 30 seconds. Keys include the locale and normalized search text where applicable. Reuse does not extend expiry. Failed and cancelled requests can be retried immediately. The cache lives in the document and clears suggestions when the visitor clears search history. HTTP reads still use `no-store`. Purchase prices, inventory and account data stay outside this cache.

The home response seeds the tree with the original server read time. Open the category dialog on a fresh home page and expect zero tree requests. Visit the FAQ in a new tab and open it twice to check one request within a minute. Repeat a search to check one suggestion read within 30 seconds. A restored home snapshot cannot extend the original deadline or replace newer data. The [cache tests](../tests/integration/catalog-cache.test.ts) also cover expiry and bounded eviction.

## Reproduce a measurement

Use a production build, the same catalog and a fresh browser profile. Record the browser, viewport, device scale, locale and whether the server image cache is cold. Measure several visits before comparing medians. Separate mobile simulation from desktop and direct network throttling. Check the largest painted image, transferred bytes, time blocked on the main thread and layout shifts. Lab results depend on the host and are separate from real visitor data.

For query profiling, start the local test service with `npm run db:up`. Then create the isolated 1,000-product dataset.

```sh
npm run db:seed:performance
npm run fx:set -- 45.00 performance
npm run perf:queries
```

For browser profiling, stop other builds in the checkout. Run `npm run perf:preview -- build` and `npm run perf:preview -- start`. In another terminal run `PERF_BROWSER_CHANNEL=chrome npm run perf:pages` or `PERF_BROWSER_CHANNEL=chrome npm run perf:motion`. These scripts use loopback port 3145.

[Mixed traffic scenarios](../scripts/mixed-load) exercise browsing and concurrent checkout against disposable fixtures. [Browser delivery checks](TESTING.md#isolated-modes) cover transfer budgets. Keep these workloads on isolated local infrastructure.
