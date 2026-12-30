import type {DemoCatalog} from './fixtures';
import en from '../fixtures/demo/feedback.en.json';
import uk from '../fixtures/demo/feedback.uk.json';

const comments: Record<'uk' | 'en', Record<string, string>> = {uk, en};
const discounts = [500, 1000, 1500];
const ratings = [9, 8, 10, 7, 8, 9, 10];

// One-based fixture positions stay independent of locale, stock, sorting and pagination.
export function storefrontExamples(catalog: DemoCatalog) {
  const markdowns: {sku: string; basisPoints: number}[] = [];
  const reviews: {slug: string; locale: 'uk' | 'en'; comment: string; ratingHalfSteps: number}[] = [];
  const inventory: {sku: string; before: number; after: number}[] = [];
  const products = catalog.products.map((product, index) => {
    const position = index + 1;
    const group = Math.floor(index / 3);
    const locale = group % 2 === 0 ? 'uk' : 'en';
    const comment = comments[locale][product.slug];
    if (Boolean(comment) !== (position % 3 === 2) || comments[locale === 'uk' ? 'en' : 'uk'][product.slug]) {
      throw new Error('Check demo feedback against the ordered product list: ' + product.slug);
    }
    if (comment) reviews.push({slug: product.slug, locale, comment, ratingHalfSteps: ratings[group % ratings.length]});
    const available = product.variants.some(v => v.initialStock > 0);
    const variants = product.variants.map(variant => {
      const {sku, initialStock: before} = variant;
      if (position % 3 === 0) markdowns.push({sku, basisPoints: discounts[group % discounts.length]});
      const after = position % 5 === 0 ? 0 : !available && sku === product.defaultSku ? 5 : before;
      if (before !== after) inventory.push({sku, before, after});
      return {...variant, initialStock: after};
    });
    return {...product, variants};
  });
  return {data: {...catalog, products}, examples: {markdowns, reviews, inventory}};
}

export type StorefrontExamples = ReturnType<typeof storefrontExamples>['examples'];
