import {mkdtemp, readdir, readFile, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import uk from '../../messages/uk.json';
import variations from '../../scripts/intent/variations.uk.json';
import type {Candidate} from '@/server/catalog/intent/ranking';

vi.mock('server-only', () => ({}));
const {batchAttempts, cloudflare, currentVectors, cutoff, dailyAttempts, dayUTC, dimensions, indexFile, liveIndex, model, readCatalog} =
  await import('@/server/catalog/intent/cloudflare');
const {rankProducts} = await import('@/server/catalog/intent/ranking');
const {compare, publicCatalog, updateCatalog} = await import('../../scripts/intent/catalog');
const config = {account: 'a'.repeat(32), token: 'fixture-only-'.repeat(4)};
const row = (index: number, axis = index) => ({index, embedding: Array.from({length: dimensions}, (_, i) => i === axis ? 2 : 0)});
const signal = () => AbortSignal.timeout(10000);
let dir: string;
beforeEach(async () => {dir = await mkdtemp(join(tmpdir(), 'local-search-'));});
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(dir, {recursive: true, force: true});
});

describe('local Workers AI adapter', () => {
  it('sends only explicit texts to the Cloudflare BGE-M3 endpoint and normalizes by response index', async () => {
    const send = vi.fn<typeof fetch>(async () => Response.json({data: [row(1), row(0)], usage: {prompt_tokens: 12}}));
    const record = vi.fn();
    const encode = cloudflare(config, dir, dayUTC(), send, record);
    const texts = ['Record a podcast', 'Light up my desk'];
    const [first, second] = await encode(texts, signal());
    expect(record.mock.calls).toEqual([[12]]);
    expect(first.slice(0, 2)).toEqual([1, 0]);
    expect(second.slice(0, 2)).toEqual([0, 1]);
    const [url, init] = send.mock.calls[0];
    expect(url).toBe('https://api.cloudflare.com/client/v4/accounts/' + config.account + '/ai/v1/embeddings');
    expect(init).toMatchObject({method: 'POST', redirect: 'error', cache: 'no-store'});
    expect(JSON.parse(String(init?.body))).toEqual({model, input: texts, encoding_format: 'float'});
    expect(Object.keys(init!.headers!)).toEqual(['Content-Type', 'Authorization']);
    expect(await readdir(dir)).toEqual([dayUTC() + '.1']);
  });

  it('rejects invalid access, stale allowance, oversize batches and aborted calls before sending', async () => {
    const send = vi.fn<typeof fetch>();
    expect(() => cloudflare({...config, account: '../bad'}, dir, dayUTC(), send)).toThrow();
    const encode = cloudflare(config, dir, dayUTC(), send);
    for (const input of [[], [' '], ['a'.repeat(601)], Array(9).fill('demo')]) await expect(encode(input, signal())).rejects.toThrow();
    await expect(encode(['one'], AbortSignal.abort())).rejects.toThrow();
    await expect(cloudflare(config, dir, '2000-01-01', send)(['one'], signal())).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
    expect(await readdir(dir)).toHaveLength(0);
  });

  it('pauses the checkout on quota refusal, hides response bodies and never retries', async () => {
    const send = vi.fn<typeof fetch>(async () => new Response('private text', {status: 429}));
    const encode = cloudflare(config, dir, dayUTC(), send);
    await expect(encode(['one'], signal())).rejects.toThrow(/^Cloudflare HTTP 429. No automatic retry.$/);
    await expect(encode(['two'], signal())).rejects.toThrow(/Paused/);
    expect(send).toHaveBeenCalledOnce();
  });

  it('refuses malformed, repeated, non-finite, wrong-size or absent vectors', async () => {
    for (const data of [[], [row(0)], [row(0), row(0)], [row(0), {...row(1), embedding: [1]}],
      [row(0), row(1, -1)], [row(0), {...row(1), embedding: Array(dimensions).fill(Infinity)}]]) {
      const encode = cloudflare(config, dir, dayUTC(), async () => Response.json({data}));
      await expect(encode(['a', 'b'], signal())).rejects.toThrow();
    }
  });

  it('preserves the original 48 slots and keeps extra capacity for short inputs only', async () => {
    const day = dayUTC();
    const send = vi.fn<typeof fetch>(async () => Response.json({data: [row(0)]}));
    const encode = cloudflare(config, dir, day, send);
    expect([batchAttempts, dailyAttempts]).toEqual([48, 500]);
    await encode(['a'.repeat(300)], signal());
    expect(await readdir(dir)).toEqual([day + '.500']);
    await Promise.all(Array.from({length: batchAttempts - 1}, (_, i) => writeFile(join(dir, day + '.' + (i + 1)), '')));
    await encode(['a'.repeat(301)], signal());
    await expect(encode(['one', 'two'], signal())).rejects.toThrow(/batch limit/);
    await expect(encode(['a'.repeat(600)], signal())).rejects.toThrow(/batch limit/);
    await encode(['demo'], signal());
    expect(send).toHaveBeenCalledTimes(3);
    expect(await readdir(dir)).toHaveLength(batchAttempts + 2);
  });

  it('shares the last two daily slots across concurrent indexing and query clients', async () => {
    const day = dayUTC();
    // Leave slots 1 and 2 free so both request types can race for them.
    for (let start = 3; start <= dailyAttempts; start += 50) {
      const count = Math.min(50, dailyAttempts - start + 1);
      await Promise.all(Array.from({length: count}, (_, i) => writeFile(join(dir, day + '.' + (start + i)), '')));
    }
    const send = vi.fn<typeof fetch>(async () => Response.json({data: [row(0)]}));
    const first = cloudflare(config, dir, day, send);
    const second = cloudflare(config, dir, day, send);
    const results = await Promise.allSettled([first(['demo'], signal()), second(['a'.repeat(600)], signal()),
      first(['short'], signal()), second(['b'.repeat(600)], signal())]);
    expect(results.filter(r => r.status === 'rejected')).toHaveLength(2);
    expect(send).toHaveBeenCalledTimes(2);
    expect(await readdir(dir)).toHaveLength(dailyAttempts);
    await expect(first(['demo'], signal())).rejects.toThrow(/request limit/);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('indexes only public fields, reuses content and matches eligible rows independently of IDs', async () => {
    const products = (await publicCatalog()).en.slice(0, 2);
    const send = vi.fn<typeof fetch>(async (_url, init) => {
      const {input} = JSON.parse(String(init?.body));
      return Response.json({data: input.map((s: string, i: number) => row(i, s.length))});
    });
    const encode = cloudflare(config, dir, dayUTC(), send);
    await updateCatalog(dir, products, encode);
    expect(JSON.parse(String(send.mock.calls[0][1]?.body)).input)
      .toEqual(products.map(p => [p.name, p.category, p.description].join('\n')));
    const changed = {...products[0], description: 'New public copy'};
    const next = await updateCatalog(dir, [changed, products[1]], encode);
    expect(next).toMatchObject({encoded: 1, reused: 1});
    expect(currentVectors(products, next.vectors).size).toBe(1);
    const withdrawn = await updateCatalog(dir, [changed], encode);
    expect(withdrawn).toMatchObject({encoded: 0, reused: 1});
    expect(send).toHaveBeenCalledTimes(2);
    const onDisk = await readFile(indexFile(dir), 'utf8');
    for (const value of [config.token, config.account, changed.description, changed.name]) expect(onDisk).not.toContain(value);
    await expect(updateCatalog(dir, products, async () => {throw new Error('offline');})).rejects.toThrow();
    expect(await readCatalog(dir)).toEqual(withdrawn.vectors);
    expect(await liveIndex(products, {})).toBeNull();
  });

  it('fits a complete public index and bilingual comparison into 23 requests, then embeds one query only', async () => {
    const catalog = await publicCatalog();
    const send = vi.fn<typeof fetch>(async (_url, init) => {
      const {input} = JSON.parse(String(init?.body));
      return Response.json({data: input.map((_s: string, i: number) => row(i))});
    });
    const encode = cloudflare(config, dir, dayUTC(), send);
    const result = await updateCatalog(dir, [...catalog.en, ...catalog.uk], encode);
    expect(result.encoded).toBe(168);
    expect(await compare(catalog, result.vectors, encode)).toHaveLength(12);
    expect(send).toHaveBeenCalledTimes(23);
    vi.stubGlobal('fetch', send);
    const live = await liveIndex(catalog.en, {STORE_AI_INDEX_DIRECTORY: dir, STORE_AI_CHECKED_UTC: dayUTC(),
      STORE_AI_ACCOUNT_ID: config.account, STORE_AI_API_TOKEN: config.token});
    expect(live?.index.size).toBe(84);
    await live?.encode('One explicit term', signal());
    expect(send).toHaveBeenCalledTimes(24);
    expect(JSON.parse(String(send.mock.lastCall?.[1]?.body)).input).toEqual(['One explicit term']);
  });

  it('checks 32 distinct prompts on both storefronts in five batches without repeating inference', async () => {
    const catalog = await publicCatalog();
    const encode = vi.fn(async (texts: string[]) => texts.map(() => row(0).embedding));
    const results = await compare(catalog, {}, encode, true);
    expect(encode).toHaveBeenCalledTimes(5);
    expect(new Set(encode.mock.calls.flatMap(([texts]) => texts)).size).toBe(32);
    expect(results).toHaveLength(64);
    for (const locale of ['en', 'uk']) {
      expect(results).toContainEqual(expect.stringMatching('^original en ' + locale + ' charging MISS '));
      expect(results).toContainEqual(expect.stringMatching('^variation uk ' + locale + ' unrelated HIT empty '));
    }
  });
});

describe('bilingual context near the BGE-M3 cutoff', () => {
  // Reconstruct measured cosine scores on a two-dimensional unit circle. No provider data files.
  const vector = (score: number) => [score, Math.sqrt(1 - score ** 2)];
  const index = (items: Candidate[], scores: number[]) => new Map(items.map((p, i) =>
    [p.id, {text: p.name, vector: vector(scores[i])}]));
  const cases: [string, string, number, string, number][] = [
    [uk.IntentSearch.record, 'rill-podcast', 0.481, 'lark-clip', 0.502],
    [uk.IntentSearch.listen, 'tide-fins', 0.488, 'port-ribbon', 0.518],
    ['Charge my phone away from an outlet', 'chalk-cell', 0.482, 'rise-stand', 0.581]
  ];
  it.each(cases)('rescues the relevant Ukrainian title for %s', async (query, wanted, score, rival, stronger) => {
    const products = (await publicCatalog()).uk;
    const rows = [wanted, rival].map((slug, i) => ({...products.find(p => p.id === slug)!, id: String(i)}));
    const encode = vi.fn<(term: string) => Promise<number[]>>().mockResolvedValue([1, 0]);
    const result = await rankProducts(rows, query, index(rows, [score, stronger]), 2, encode, 100, cutoff);
    expect(result.ids[0]).toBe('0');
    expect(encode).toHaveBeenCalledOnce();
    expect(encode.mock.calls[0][0]).toBe(query);
  });

  it('requires context, a current vector and semantic support even for a matching category', async () => {
    const item = {id: 'new', name: 'Blue', category: 'Earbuds', description: '', skus: []};
    const accessory = {...item, id: 'other', category: 'Cases', description: 'A case for earbuds'};
    const rows = [item, accessory];
    const rank = (term: string, score: number) =>
      rankProducts(rows, term, index(rows, [score, 0.49]), 2, async () => [1, 0], 100, cutoff);
    expect((await rank(variations.commute, 0.45)).ids).toEqual(['new']);
    expect((await rank(variations.commute, 0.39)).ids).toEqual([]);
    for (const term of ['music', 'a train ride', 'music on a business call', 'FM radio for music on the bus', variations.speaker]) {
      expect((await rank(term, 0.49)).ids).toEqual([]);
    }
    expect((await rankProducts(rows, variations.commute, index([accessory], [0.49]), 2, async () => [1, 0], 100, cutoff)).ids)
      .toEqual([]);
    expect(await rankProducts(rows, variations.commute, index(rows, [0.49, 0.49]), 2, undefined, 100, cutoff))
      .toEqual({ids: [], fallback: true});
  });

  it('distinguishes an outage from an explicit cable or charging stand request', async () => {
    const rows = [{id: 'new', name: 'Blue', category: 'Power banks', description: '', skus: []}];
    const rank = (query: string) => rankProducts(rows, query, index(rows, [0.49]), 2, async () => [1, 0], 100, cutoff);
    expect((await rank('Keep a device charged during power outages')).ids).toEqual(['new']);
    for (const query of [variations.cable, 'charging stand for travel', 'charge a phone near an outlet']) {
      expect((await rank(query)).ids).toEqual([]);
    }
  });
});
