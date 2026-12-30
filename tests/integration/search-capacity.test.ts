import {describe, expect, it} from 'vitest';
import {listingHeading} from '../../scripts/mixed-load/metrics';
import {scanSummary} from '../../scripts/mixed-load/plans';
import {probes, resultSlugs, termProbes, type Product} from '../../scripts/mixed-load/search-cases';
import uk from '../../scripts/mixed-load/terms.uk.json';

function catalog(): Product[] {
  return (['uk', 'en'] as const).flatMap(locale => Array.from({length: 12}, (_, i) => ({
    locale, name: (locale === 'uk' ? uk.camera : 'camera') + ' ' + i, slug: 'item-' + i,
    stocked: i < 10, connected: true, alphabetical: 20 - i, description: ''
  })));
}

describe('local search capacity checks', () => {
  it('resolves the actual listing heading and rejects unrelated live counts', () => {
    const html = '<section class="listing-results min-w-0" aria-labelledby="_R_a_"><h2 id="_R_a_" aria-live="polite">1 product</h2>';
    expect(listingHeading(html)).toBe('1 product');
    expect(listingHeading(html.replace('id="_R_a_"', 'id="other"'))).toBeUndefined();
    const listing = termProbes(catalog(), 'camera')[1];
    expect(() => resultSlugs(listing, html)).toThrow();
    expect(resultSlugs(listing, html.replace('1 product', '12 products') + '<article data-product="one">')).toEqual(['one']);
  });

  it('checks case-insensitive suggestions separately from stock-first listing order', () => {
    const rows = catalog();
    rows[11].name = 'Other';
    rows[11].description = uk.camera;
    const [suggest, listing] = termProbes(rows, 'common');
    expect(suggest.expected).toEqual(['item-10', 'item-9', 'item-8', 'item-7', 'item-6', 'item-5']);
    expect(listing.total).toBe(12);
    expect(listing.expected).toEqual(rows.slice(0, 8).map(p => p.slug));
    expect(termProbes(rows, 'missing').every(p => !p.total && !p.expected.length)).toBe(true);
  });

  it('covers both languages, complete five-request groups and repeated filters at the stock boundary', () => {
    const rows = catalog();
    for (const p of rows.filter(p => p.slug === 'item-1')) {
      p.slug = 'steadypod';
      p.description = p.locale === 'uk' ? uk.description : 'quarter-inch';
    }
    const groups = probes(rows);
    expect(groups.map(group => group.length)).toEqual([5, 5, 5, 5]);
    expect(new Set(groups.flat().map(p => p.planKey)).size).toBe(20);
    for (const group of groups.slice(2)) {
      const browse = group[4];
      const url = new URL(browse.path, 'http://localhost');
      expect(url.searchParams.getAll('attr.connection')).toEqual(['bluetooth', 'usb-c']);
      expect(url.searchParams.get('page')).toBe('2');
      expect(browse.expected).toEqual(['item-8', 'item-9', 'item-10', 'item-11']);
    }
  });

  it('counts rows examined per loop and keeps only aggregate scan information', () => {
    const scan = scanSummary({'Node Type': 'Nested Loop', 'Actual Rows': 5, 'Actual Loops': 1, Plans: [
      {'Node Type': 'Index Scan', 'Relation Name': 'ProductTranslation', 'Actual Rows': 3, 'Actual Loops': 2,
        'Rows Removed by Filter': 1, 'Rows Removed by Index Recheck': 2},
      {'Node Type': 'Seq Scan', 'Relation Name': 'Product', 'Actual Rows': 2, 'Actual Loops': 1, 'Rows Removed by Filter': 1}
    ]});
    expect(scan).toEqual({translationRows: 12, removed: 3, scans: ['Product/Seq Scan', 'ProductTranslation/Index Scan']});
  });
});
