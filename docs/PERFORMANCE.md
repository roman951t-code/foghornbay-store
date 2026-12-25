# Performance

## Follow the first image

The [home page](../src/app/%5Blocale%5D/page.tsx) preloads its first promotion. [StoreImage](../src/components/ui/store-image.tsx) assigns high priority to the image and its matching preload. Other slides remain lazy. A static background occupies the image area during loading. A decoded photo can appear before hydration.

The [card photo](../src/components/catalog/card-photo.tsx) uses the browser's rendered slot width when supported and supplies a fallback for one-column phones and capped cards. The [image configuration](../next.config.ts) includes 300 and 600 pixel candidates for the card grid. The full product gallery keeps its own sizes and quality.

## Follow a database read

[Category navigation](../src/server/catalog/category-tree.ts) groups published products by category, ranks localized examples and chooses a photo independently. This keeps a category's count correct when a product has several photos or none. The server rolls direct groups up into the tree. The [public home query](../src/server/content/public-content.ts) reads shared collection cards once and restores editorial order.

## Reuse catalog data in a browser tab

The [catalog cache](../src/lib/catalog-cache.ts) stores two public category trees for up to 60 seconds and 20 suggestion results for up to 30 seconds. Keys include the locale and normalized search text where applicable. Reuse does not extend expiry. Failed and cancelled requests can be retried immediately. The cache lives in the document and clears suggestions when the visitor clears search history. HTTP reads still use `no-store`. Purchase prices, inventory and account data stay outside this cache.

Open the category dialog twice and repeat a query with the network panel open. Expect one request per successful look-up within its window. Reload for a cold comparison. The [cache tests](../tests/integration/catalog-cache.test.ts) also cover expiry and bounded eviction.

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
