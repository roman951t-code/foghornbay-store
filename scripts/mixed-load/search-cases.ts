import assert from 'node:assert/strict';
import type {Client} from 'pg';
import {categories} from '../../prisma/fixtures/demo/catalog.uk.json';
import uk from './terms.uk.json';
import {listingHeading} from './metrics';
import type {Job} from './server';

const terms = {uk, en: {common: 'CA', camera: 'camera', description: 'quarter-inch', missing: 'model-9z-404'}};
const locales = ['uk', 'en'] as const;
const queries = ['common', 'camera', 'description', 'missing'] as const;
const perPage = 8;

export type Product = {
  slug: string; locale: 'uk' | 'en'; name: string; description: string;
  stocked: boolean; connected: boolean; alphabetical: number;
};

export type Probe = Job & {
  route: 'category' | 'filter' | 'search'; planKey: string; expected: string[]; total: number;
};

// Read the fixture once, outside traffic. Use database collation for name ties and
// creation order, then compute matching, ranking and paging independently in JS.
export async function inventory(sql: Client, size: number) {
  const {rows} = await sql.query<Product>(`SELECT p.slug, t.locale, t.name, t.description,
    bool_or(v.stock > 0) AS stocked, row_number() OVER (ORDER BY lower(t.name), p.id)::int AS alphabetical,
    EXISTS (SELECT 1 FROM "ProductAttribute" a JOIN "AttributeValue" av ON av.id = a."valueId"
      JOIN "AttributeDefinition" d ON d.id = av."attributeId" WHERE a."productId" = p.id
      AND d.code = 'connection' AND av.code IN ('bluetooth', 'usb-c')) AS connected
    FROM "Product" p JOIN "ProductTranslation" t ON p.id = t."productId"
    JOIN "ProductVariant" v ON p.id = v."productId" WHERE p.status = 'PUBLISHED'
    GROUP BY p.id, t.locale, t.name, t.description ORDER BY stocked DESC, p."createdAt" DESC, p.id`);
  for (const locale of locales) assert.equal(rows.filter(p => p.locale === locale).length, size);
  return rows;
}

function slugs(rows: Product[]) {
  return rows.map(p => p.slug);
}

export function termProbes(rows: Product[], kind: typeof queries[number]): Probe[] {
  return locales.flatMap(locale => {
    const q = terms[locale][kind];
    const lower = q.toLowerCase();
    const prefix = locale === 'uk' ? '/uk' : '';
    const matches = rows.filter(p => p.locale === locale && (p.name + ' ' + p.description).toLowerCase().includes(lower));
    const starts = (p: Product) => Number(p.name.toLowerCase().startsWith(lower));
    const ranked = [...matches].sort((a, b) => starts(b) - starts(a) || a.alphabetical - b.alphabetical);
    const suffix = '-' + locale + '-' + kind;
    return [
      {route: 'search', planKey: 'search' + suffix, path: '/api/catalog/search?' + new URLSearchParams({locale, q}),
        expected: slugs(ranked.slice(0, 6)), total: matches.length},
      {route: 'filter', planKey: 'filter' + suffix, path: prefix + '/catalog?' + new URLSearchParams({q, perPage: String(perPage)}),
        expected: slugs(matches.slice(0, perPage)), total: matches.length}
    ];
  });
}

export function probes(rows: Product[]) {
  return queries.map((kind, i) => {
    const group = termProbes(rows, kind);
    for (const probe of group) {
      if (kind === 'missing') assert.equal(probe.total, 0);
      else if (kind === 'description') {
        assert.ok(probe.total > 0 && probe.expected.every(slug => slug.includes('steadypod')));
      } else assert.ok(probe.total >= 6);
    }
    const locale = locales[i % 2];
    const path = locale === 'uk' ? '/uk/c/' + encodeURIComponent(categories.electronics.slug) : '/c/electronics';
    const category = rows.filter(p => p.locale === locale && p.connected);
    const boundary = category.findIndex(p => !p.stocked);
    assert.ok(boundary >= perPage);
    const page = i < 2 ? 1 : 1 + Math.floor(boundary / perPage);
    const params = new URLSearchParams({perPage: String(perPage), page: String(page)});
    params.append('attr.connection', 'bluetooth');
    params.append('attr.connection', 'usb-c');
    group.push({route: 'category', planKey: 'category-' + locale + '-' + (i < 2 ? 'first' : 'boundary'),
      path: path + '?' + params, total: category.length, expected: slugs(category.slice((page - 1) * perPage, page * perPage))});
    return group;
  });
}

export function resultSlugs(probe: Probe, data: string): string[] {
  if (probe.route === 'search') {
    return JSON.parse(data).products.map(({href}: {href: string}) => {
      assert.ok(href.startsWith('/p/'));
      return href.slice(3);
    });
  }
  const title = listingHeading(data);
  assert.ok(title, 'Missing results heading');
  assert.equal(Number(title.replace(/\D/g, '')), probe.total);
  return [...data.matchAll(/data-product="([^"]+)"/g)].map(m => m[1]);
}
