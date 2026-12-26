# Product search by intent

After [local setup](../README.md#run-locally), stop the regular development server and use the offline mode on port 3000.

```sh
STORE_AI_SEARCH=fixture npm run dev
```

Open the sparkle button in the header, choose a suggestion and submit. The local fixture recognizes five concepts in English and Ukrainian. Typing, ordinary search and choosing a suggestion make no inference requests. Restart without the flag to hide the dialog.

## Ranking and inventory

The [ranker](../src/server/catalog/intent/ranking.ts) gives direct SKU and name matches priority. Other queries can combine lexical scores, cosine similarity and bilingual product-type cues. The [server](../src/server/catalog/intent/search.ts) rechecks publication, localized text, offers and stock. It keeps up to six results and places unavailable matches last. The expanded demo has 84 products and 168 localized documents. The [packed catalog](../src/server/catalog/intent/catalog.json) contains public document fingerprints and 1024-dimensional float vectors only. The server ignores stale fingerprints.

## Optional live model

Local inference requires a private POSIX terminal and your own [Workers AI](https://developers.cloudflare.com/workers-ai/get-started/rest-api/) access. Check the [Free allocation](https://developers.cloudflare.com/workers-ai/platform/pricing/) and [data policy](https://developers.cloudflare.com/workers-ai/platform/data-usage/) first. Use only public demo text. Explicit searches can send the submitted query to Cloudflare. Keep personal details out of it.

1. Use `npm run search:connect -- --save` for a two-phrase probe with hidden prompts. Keep the scoped credential in the ignored owner-only file.
2. With at least 500 Neurons available on Workers Free, run `npm run search:index -- --free`. The command reuses unchanged documents and evaluates bilingual queries. Add `--extended` for the wider comparison. Use `npm run search:pack` only to rebuild the server snapshot after reviewing the fixture.
3. Run `npm run search:dev` on the same UTC day. Each checkout permits 500 attempts per UTC day including at most 48 larger calls. Provider errors fall back to keyword matches.

This repository uses example hosting origins and ships without deployment credentials. [Production mode](../src/env/intent.ts) requires a verified Production context and explicit server settings. The [shared budget](../src/server/catalog/intent/production.ts) uses PostgreSQL to cap inference across workers and pause on quota refusal. Keep credentials out of browser code, logs, build artifacts and Git. [Integration tests](../tests/integration/intent-production.test.ts) exercise the Production path with a mocked provider and a disposable database.
