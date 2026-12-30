import {afterAll, beforeAll, describe, expect, it, vi} from 'vitest';
import {basket, databaseTime, db, pricedQuote, receiptData, setupCommerce, teardownCommerce} from './commerce-fixture';

beforeAll(async () => {
  await setupCommerce();
  // Only transactions that explicitly put this isolated schema before pg_catalog see the test clock.
  await db.$executeRaw`
    CREATE FUNCTION clock_timestamp() RETURNS timestamptz LANGUAGE sql VOLATILE AS $$
      SELECT current_setting('fixture.placed_at')::timestamptz
    $$
  `;
}, 30000);
afterAll(teardownCommerce);

describe('receipt timing', () => {
  it.each([1, 4])('places fresh quotes with Node ahead of PostgreSQL (basket count %i)', async count => {
    const sources = await Promise.all(Array.from({length: count}, () => basket()));
    const before = await databaseTime();
    vi.useFakeTimers({toFake: ['Date'], now: before.getTime() + 60_000});
    let quotes;
    try {
      quotes = await Promise.all(sources.map(source => pricedQuote(source)));
    } finally {
      vi.useRealTimers();
    }
    const after = await databaseTime();
    await Promise.all(quotes.map(async (quote, i) => {
      const order = await db.order.create({data: receiptData(sources[i], quote)});
      expect(quote.issuedAt.getTime()).toBeGreaterThanOrEqual(before.getTime());
      expect(quote.issuedAt.getTime()).toBeLessThanOrEqual(after.getTime());
      expect(quote.expiresAt.getTime() - quote.issuedAt.getTime()).toBe(900_000);
      expect(order.placedAt.getTime()).toBeGreaterThanOrEqual(quote.issuedAt.getTime());
      expect(order.placedAt.getTime()).toBeLessThan(quote.expiresAt.getTime());
    }));
  });

  it.each([
    {age: -1, accepted: false},
    {age: 0, accepted: true},
    {age: 899_999, accepted: true},
    {age: 900_000, accepted: false}
  ])('checks the receipt trigger at $age ms from issue', async ({age, accepted}) => {
    const source = await basket();
    const issuedAt = new Date('2030-03-01T00:00:00.123Z');
    const quote = await pricedQuote(source, {issuedAt});
    const at = new Date(issuedAt.getTime() + age);
    const placement = db.$transaction(async tx => {
      await tx.$queryRaw`
        SELECT set_config('search_path', format('%I, pg_catalog', current_schema()), true),
               set_config('fixture.placed_at', ${at.toISOString()}, true)
      `;
      return tx.order.create({data: receiptData(source, quote)});
    });
    if (accepted) {
      await expect(placement).resolves.toMatchObject({placedAt: at});
    } else {
      await expect(placement).rejects.toThrow(/QUOTE_EXPIRED/);
      expect(await db.order.count({where: {quoteId: quote.id}})).toBe(0);
      expect((await db.checkoutQuote.findUniqueOrThrow({where: {id: quote.id}})).consumedAt).toBeNull();
    }
  });
});
