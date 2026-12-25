import {randomUUID} from 'node:crypto';
import {afterAll, beforeAll, describe, expect, it, vi} from 'vitest';
import {assertLocalDatabase} from '../../scripts/lib/database-target.mjs';
import uk from '../fixtures/catalog.uk.json';

vi.mock('server-only', () => ({}));
const {createDatabaseClient} = await import('@/server/db/factory');
const {getPublicProductBySlug} = await import('@/server/catalog/published-product');
const db = createDatabaseClient(assertLocalDatabase(process.env.DATABASE_URL, 'test'));
const prefix = `catalog-${randomUUID()}-`;
let rootId: string;

function category(label: string, parentId: string | null = null) {
  return db.category.create({data: {parentId, slugUk: prefix + label + '-uk', slugEn: prefix + label}});
}

function product(label: string) {
  return db.product.create({data: {slug: prefix + label, primaryCategoryId: rootId}});
}

async function categoryPath(id: string) {
  const rows = await db.$queryRaw<{slug: string}[]>`
    WITH RECURSIVE path AS (
      SELECT id, "parentId", "slugEn", 0 AS depth FROM "Category" WHERE id = ${id}::uuid
      UNION ALL
      SELECT parent.id, parent."parentId", parent."slugEn", path.depth + 1
      FROM "Category" parent JOIN path ON parent.id = path."parentId"
    )
    SELECT "slugEn" AS slug FROM path ORDER BY depth DESC`;
  return rows.map(row => row.slug);
}

beforeAll(async () => {rootId = (await category('root')).id;});
afterAll(async () => {
  try {
    await db.product.deleteMany({where: {slug: {startsWith: prefix}}});
    await db.category.deleteMany({where: {slugEn: {startsWith: prefix}}});
    await db.attributeDefinition.deleteMany({where: {code: {startsWith: prefix}}});
  } finally {
    await db.$disconnect();
  }
});

describe('category paths', () => {
  it('moves a subtree at arbitrary depth and preserves the product category and stable ID', async () => {
    const branch = await category('audio', rootId);
    const middle = await category('portable', branch.id);
    const leaf = await category('radios', middle.id);
    const alternate = await category('electronics');
    const item = await db.product.create({data: {slug: prefix + 'radio', primaryCategoryId: leaf.id}});
    await db.category.update({where: {id: branch.id}, data: {parentId: alternate.id}});
    expect(await categoryPath(leaf.id)).toEqual([alternate.slugEn, branch.slugEn, middle.slugEn, leaf.slugEn]);
    expect((await db.product.findUniqueOrThrow({where: {id: item.id}})).primaryCategoryId).toBe(leaf.id);
    await expect(db.category.delete({where: {id: leaf.id}})).rejects.toMatchObject({code: 'P2003'});
  });

  it('enforces each locale segment among roots and siblings and permits reuse under a different parent', async () => {
    const first = await category('first');
    const second = await category('second');
    await expect(db.category.create({data: {slugUk: first.slugUk, slugEn: prefix + 'other'}}))
      .rejects.toMatchObject({code: 'P2002'});
    const left = await category('headphones', first.id);
    const right = await category('headphones', second.id);
    await expect(db.category.create({data: {parentId: first.id, slugUk: prefix + 'other', slugEn: left.slugEn}}))
      .rejects.toMatchObject({code: 'P2002'});
    await expect(db.category.update({where: {id: right.id}, data: {parentId: first.id}}))
      .rejects.toMatchObject({code: 'P2002'});
    expect((await db.category.findUniqueOrThrow({where: {id: right.id}})).parentId).toBe(second.id);
    await expect(db.category.create({data: {slugUk: '../bad', slugEn: prefix + 'bad-segment'}}))
      .rejects.toThrow(/Category_slugs_valid/);
  });

  it('rejects self-parenting and indirect cycles', async () => {
    const parent = await category('ancestor', rootId);
    const child = await category('child', parent.id);
    const leaf = await category('leaf', child.id);
    await expect(db.category.update({where: {id: parent.id}, data: {parentId: parent.id}}))
      .rejects.toThrow(/its own ancestor/);
    await expect(db.category.update({where: {id: parent.id}, data: {parentId: leaf.id}}))
      .rejects.toThrow(/its own ancestor/);
    expect(await categoryPath(leaf.id)).toEqual([prefix + 'root', parent.slugEn, child.slugEn, leaf.slugEn]);
  });

  it('rejects a bulk insert that closes a cycle between new nodes', async () => {
    const firstId = randomUUID();
    const secondId = randomUUID();
    await expect(db.category.createMany({data: [
      {id: firstId, parentId: secondId, slugEn: prefix + 'one', slugUk: prefix + 'one'},
      {id: secondId, parentId: firstId, slugEn: prefix + 'two', slugUk: prefix + 'two'}
    ]})).rejects.toThrow(/its own ancestor/);
    expect(await db.category.count({where: {id: {in: [firstId, secondId]}}})).toBe(0);
  });

  it.each(['ReadCommitted', 'RepeatableRead'] as const)('prevents competing subtree moves at %s', async isolationLevel => {
    const left = await category('left-' + isolationLevel.toLowerCase());
    const right = await category('right-' + isolationLevel.toLowerCase());
    const leftLeaf = await category('tip', left.id);
    const rightLeaf = await category('tip', right.id);
    const gate = Promise.withResolvers<void>();
    let arrived = 0;
    // Each transaction owns a different root. Their immediate destination rows
    // differ, so only checking the proposed parent would miss this cycle.
    const move = (id: string, parentId: string) => db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Category" WHERE id = ${id}::uuid FOR UPDATE`;
      if (++arrived === 2) gate.resolve();
      await gate.promise;
      return tx.category.update({where: {id}, data: {parentId}});
    }, {isolationLevel, timeout: 10000});
    const results = await Promise.allSettled([move(left.id, rightLeaf.id), move(right.id, leftLeaf.id)]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const roots = await db.category.findMany({where: {id: {in: [left.id, right.id]}, parentId: null}});
    expect(roots).toHaveLength(1);
  });
});

describe('products and sellable variants', () => {
  it('reads product relations together without the pg concurrent query deprecation', async () => {
    const item = await product('relation-reads');
    const sku = await db.productVariant.create({data: {productId: item.id, sku: item.slug, priceUsdCents: 100, stock: 2}});
    await db.productTranslation.create({data: {productId: item.id, locale: 'en', name: 'Radio', description: 'Demo'}});
    await db.product.update({where: {id: item.id}, data: {status: 'PUBLISHED', defaultVariantId: sku.id}});

    const warnings: string[] = [];
    function capture(warning: Error) {
      if (warning.message.includes('Calling client.query()')) warnings.push(warning.message);
    }
    process.on('warning', capture);
    try {
      const view = await getPublicProductBySlug(db, 'en', item.slug);
      expect(view).toMatchObject({name: 'Radio', variants: [{id: sku.id}], images: [], specs: []});
      await new Promise(resolve => setImmediate(resolve));
      expect(warnings).toEqual([]);
    } finally {
      process.off('warning', capture);
    }
  });

  it('requires a real primary category, a Latin slug and a default SKU owned by a published product', async () => {
    const draft = await product('draft');
    await expect(db.product.create({data: {slug: prefix + 'orphan', primaryCategoryId: randomUUID()}}))
      .rejects.toMatchObject({code: 'P2003'});
    await expect(db.product.create({data: {slug: prefix + 'bad/slug', primaryCategoryId: rootId}}))
      .rejects.toThrow(/Product_slug_valid/);
    await expect(product('draft')).rejects.toMatchObject({code: 'P2002'});
    await expect(db.product.update({where: {id: draft.id}, data: {status: 'PUBLISHED'}}))
      .rejects.toThrow(/Product_published_variant/);
    const other = await product('other');
    const foreign = await db.productVariant.create({data: {productId: other.id, sku: prefix + 'foreign', priceUsdCents: 100, stock: 2}});
    await expect(db.product.update({where: {id: draft.id}, data: {status: 'PUBLISHED', defaultVariantId: foreign.id}}))
      .rejects.toMatchObject({code: 'P2003'});
    expect((await db.product.findUniqueOrThrow({where: {id: draft.id}})).status).toBe('DRAFT');
  });

  it('publishes a product and its first SKU atomically, retains zero stock and protects the selected variant', async () => {
    const id = randomUUID();
    const variantId = randomUUID();
    const data = {id, primaryCategoryId: rootId, slug: prefix + 'atomic', defaultVariantId: variantId, status: 'PUBLISHED'} as const;
    await db.$transaction(async tx => {
      await tx.product.create({data});
      await tx.productVariant.create({
        data: {id: variantId, productId: id, sku: prefix + 'atomic', priceUsdCents: 12099, stock: 0, gtin: '00123456789012'}
      });
    });
    const published = await db.product.findUniqueOrThrow({where: {id}, include: {defaultVariant: true}});
    expect(published.defaultVariant).toMatchObject({id: variantId, priceUsdCents: 12099, stock: 0, gtin: '00123456789012'});
    await expect(db.productVariant.delete({where: {id: variantId}})).rejects.toMatchObject({code: 'P2003'});
    await db.$transaction(async tx => {
      await tx.product.update({where: {id}, data: {status: 'ARCHIVED', defaultVariantId: null}});
      await tx.productVariant.delete({where: {id: variantId}});
    });
    expect(await db.productVariant.count({where: {productId: id}})).toBe(0);
  });

  it('enforces global SKU and per-product option identity independent of JSON key order', async () => {
    const first = await product('options-one');
    const second = await product('options-two');
    const base = {productId: first.id, sku: prefix + 'black', priceUsdCents: 6500, stock: 2, options: {color: 'black', size: 'small'}};
    await db.productVariant.create({data: base});
    await expect(db.productVariant.create({data: {...base, productId: second.id}})).rejects.toMatchObject({code: 'P2002'});
    const reversed = {size: 'small', color: 'black'};
    await expect(db.productVariant.create({data: {...base, sku: prefix + 'duplicate', options: reversed}}))
      .rejects.toMatchObject({code: 'P2002'});
    const other = await db.productVariant.create({
      data: {...base, productId: second.id, sku: prefix + 'different-product', options: reversed}
    });
    expect(other.gtin).toBeNull();
    await db.productVariant.create({data: {...base, sku: prefix + 'white', options: {size: 'small', color: 'white'}, priceUsdCents: 7500}});
    expect(await db.productVariant.count({where: {productId: first.id}})).toBe(2);
  });

  it('rejects invalid option shapes, negative stock or prices and invalid identifiers', async () => {
    const item = await product('invalid-variant');
    const data = {productId: item.id, sku: prefix + 'invalid', priceUsdCents: 0, stock: 0};
    for (const options of [[], {size: 1}, {size: ' Large '}, {Color: 'black'}]) {
      await expect(db.productVariant.create({data: {...data, options}})).rejects.toThrow(/ProductVariant_options_valid/);
    }
    await expect(db.productVariant.create({data: {...data, stock: -1}})).rejects.toThrow(/ProductVariant_stock_nonnegative/);
    await expect(db.productVariant.create({data: {...data, priceUsdCents: -1}})).rejects.toThrow(/ProductVariant_price_nonnegative/);
    await expect(db.productVariant.create({data: {...data, sku: ' '}})).rejects.toThrow(/ProductVariant_sku_valid/);
    await expect(db.productVariant.create({data: {...data, gtin: 'x'}})).rejects.toThrow(/ProductVariant_gtin_valid/);
    const one = await db.productVariant.create({data});
    expect(one.options).toEqual({});
    await expect(db.productVariant.create({data: {...data, sku: prefix + 'second-optionless'}})).rejects.toMatchObject({code: 'P2002'});
  });
});

describe('translated catalog data', () => {
  it('can publish one complete locale while the other translation is being prepared', async () => {
    const item = await product('english-only');
    const sku = await db.productVariant.create({
      data: {productId: item.id, sku: prefix + 'english-only', priceUsdCents: 2099, stock: 3}
    });
    await db.productTranslation.create({
      data: {productId: item.id, locale: 'en', name: 'Speaker', description: 'Portable speaker.'}
    });
    const publishedIn = (locale: 'uk' | 'en') => db.product.count({
      where: {id: item.id, status: 'PUBLISHED', translations: {some: {locale}}}
    });
    expect(await publishedIn('en')).toBe(0);
    await db.product.update({where: {id: item.id}, data: {status: 'PUBLISHED', defaultVariantId: sku.id}});
    expect(await publishedIn('en')).toBe(1);
    expect(await publishedIn('uk')).toBe(0);
  });

  it('stores bilingual product and category copy, media and reusable filter values', async () => {
    const item = await product('bilingual');
    await db.categoryTranslation.createMany({data: [
      {categoryId: rootId, locale: 'en', name: 'Audio'}, {categoryId: rootId, locale: 'uk', name: uk.category}
    ]});
    await expect(db.productTranslation.create({data: {productId: item.id, locale: 'en', name: 'Radio', description: '   '}}))
      .rejects.toThrow(/ProductTranslation_copy_present/);
    await db.productTranslation.createMany({data: [
      {productId: item.id, locale: 'uk', name: uk.product, description: uk.description},
      {productId: item.id, locale: 'en', name: 'Portable radio', description: 'A compact radio with a tuning dial.'}
    ]});
    await expect(db.productTranslation.create({data: {productId: item.id, locale: 'en', name: 'Radio', description: 'Copy'}}))
      .rejects.toMatchObject({code: 'P2002'});
    const attribute = await db.attributeDefinition.create({
      data: {
        code: prefix + 'power',
        translations: {create: [{locale: 'uk', name: uk.attribute}, {locale: 'en', name: 'Power source'}]}
      }
    });
    const value = await db.attributeValue.create({
      data: {
        attributeId: attribute.id,
        code: 'battery',
        translations: {create: [{locale: 'uk', label: uk.value}, {locale: 'en', label: 'Battery'}]}
      }
    });
    const assignment = {productId: item.id, valueId: value.id};
    await db.productAttribute.create({data: assignment});
    await expect(db.productAttribute.create({data: assignment})).rejects.toMatchObject({code: 'P2002'});
    await db.productMedia.create({
      data: {
        productId: item.id,
        url: '/demo/radio.jpg',
        translations: {create: [{locale: 'uk', alt: uk.alt}, {locale: 'en', alt: 'Front of the portable radio'}]}
      }
    });
    const ukrainian = {where: {locale: 'uk'}} as const;
    const localized = await db.product.findUniqueOrThrow({
      where: {id: item.id},
      include: {
        translations: ukrainian,
        media: {include: {translations: ukrainian}},
        attributes: {include: {value: {include: {translations: ukrainian}}}}
      }
    });
    expect(localized.translations.map(t => t.name)).toEqual([uk.product]);
    expect(localized.media[0].translations[0].alt).toBe(uk.alt);
    expect(localized.attributes[0].value.translations[0].label).toBe(uk.value);
  });
});
