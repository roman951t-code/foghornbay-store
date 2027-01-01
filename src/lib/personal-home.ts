import type {CatalogProduct} from './catalog-query';
import type {HistoryOrder} from './orders';

export type PersonalHomeData = {
  recentlyViewed: CatalogProduct[];
  latestOrder: Pick<HistoryOrder, 'id' | 'placedAt' | 'status' | 'total'> | null;
};
