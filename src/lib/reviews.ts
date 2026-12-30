import type {StoreLocale} from '@/i18n/routing';
import type {Money} from './pricing/money';

export type ReviewText = {
  id: string; locale: StoreLocale; rating: number; comment: string;
  advantages: string | null; disadvantages: string | null; createdAt: Date; updatedAt: Date;
};
export type OwnReview = ReviewText & {status: 'PUBLISHED' | 'PENDING' | 'HIDDEN'; productId: string};
export type ReviewHistoryEntry = OwnReview & {
  product: {
    name: string; slug: string; image: string | null; sku: string; variantLabel: string | null;
    price: Money | null; regular: Money | null; fromPrice: boolean;
  } | null;
};
export function reviewPageNumber(value?: string | string[]) {
  return typeof value === 'string' && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Math.max(1, Number(value)) : 1;
}
