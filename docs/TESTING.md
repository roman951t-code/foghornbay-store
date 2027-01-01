# Testing

Follow the [quick start](../README.md#run-locally) through database startup and Prisma generation. Run checks from the project root. Use a dedicated test service and the default provider.

```sh
npm run verify
```

The [CI workflow](../.github/workflows/verify.yml) checks the Netlify rule budget before installation and runs the same verification command after a clean dependency install and Prisma generation. Its job has read-only repository permissions and a temporary PostgreSQL service.

| Command | What it checks |
| --- | --- |
| `npm run check:rate-limits` | Two Netlify Free rules, per-minute thresholds and aggregation keys |
| `npm run lint` | ESLint with zero warnings |
| `npm run typecheck` | Next.js route types and TypeScript |
| `npm run test:integration` | Target validation, migrations and the Vitest suite |
| `npm run check:docs` | Local links, script names, dependency pins, workflow scope, environment exclusions and locale key parity |

## Tests worth reading

- [Public catalog](../tests/integration/public-catalog.test.ts) checks localized category paths, images, subtree counts and empty states.
- [Comparison](../tests/integration/comparison.test.ts) checks suggestions in both languages, unavailable prices, untranslated products and stale embeddings without a provider call.
- [Catalog extensions](../tests/integration/catalog-extensions.test.ts) demonstrates scheduled visibility, photo removal and locale-specific metadata. [Photo route tests](../tests/integration/store-publication.test.ts) cover invalid paths and cache headers.
- [Cart handoff](../tests/integration/cart-merge.test.ts) and [wishlist handoff](../tests/integration/wishlist-merge.test.ts) cover guest-to-account transitions.
- [Quote timing](../tests/integration/quote-clock.test.ts) tests the first and last valid millisecond of the purchase window.
- [HTTP contracts](../tests/integration/delivery.test.ts) use injected responses to exercise cache headers, redirects, notices and throttling without contacting a host.

## Browser tests

The [product page tests](../tests/e2e/product-detail.ts) exercise mouse drags, touch swipes, zoom panning and keyboard navigation. The [four-photo gallery](../tests/e2e/hosted-catalog.ts) also checks wraparound and the original thumbnail selection.

Use installed Edge or select Chrome as shown below. Playwright Core uses the existing browser installation. Run one suite at a time in a checkout where `.next` can be replaced. The [runner](../tests/e2e/run.ts) creates a disposable database, builds the application, serves it at `localhost:3146` and removes its database at the end.

```sh
E2E_BROWSER_CHANNEL=chrome npm run test:e2e
```

The standard journeys cover the catalog, responsive layout, sign-in, account isolation, cart recovery, checkout and order history. Browser artifacts belong under the ignored `.local` directory. Some tests check platform-specific file permissions and run only on the corresponding operating system.

### Isolated modes

Use a separate checkout with no dotenv files except `.env.example`. Install dependencies and generate Prisma there. Supply only the loopback `TEST_DATABASE_URL` in the process environment. Keep live provider settings unset. Select one option per run, for example `E2E_BROWSER_CHANNEL=chrome npm run test:e2e -- --hosted-catalog`.

| Option | Focus |
| --- | --- |
| `--intent` | [Offline AI search](AI_SEARCH.md), keyboard controls, both themes, mobile layout and stale responses |
| `--hosted-catalog` | Expanded local fixture, galleries, variants, stock and search |
| `--transitions` | Sign-in, session changes and checkout transitions |
| `--freshness` | Response headers, changes to published data and indexing |
| `--release` | Local builds with and without build-time data, route inventory, readiness and recovery |
| `--delivery` or `--payload` | Transfer budgets for key routes, with extra message checks in payload mode |
| `--semantics` | Keyboard and landmark checks with a trusted local axe-core bundle supplied through `E2E_AXE_PATH` |

The browser and [performance](PERFORMANCE.md) suites run separately from CI.
