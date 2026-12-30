import {useMessages} from 'next-intl';

type Dictionary = typeof import('../../messages/en.json');
type Namespace = keyof Dictionary;

const shared = [
  'Auth', 'Cart', 'Catalog', 'CatalogDialog', 'Compare', 'NotFound', 'PageError',
  'ProductCard', 'Search', 'ServiceStrip', 'Sidebar', 'Toast'
] as const satisfies readonly Namespace[];

const pages = {
  home: ['PersonalHome', 'Newsletter', 'Orders'],
  listing: ['Listing'],
  product: ['Carriers', 'ProductDetail', 'Reviews'],
  wishlist: ['Wishlist', 'Listing', 'Reviews'],
  profile: ['Profile', 'DemoData', 'Checkout'],
  orders: ['Carriers', 'Orders', 'Checkout', 'Listing'],
  feedback: ['Reviews', 'Listing'],
  sessions: ['Sessions'],
  viewed: ['Viewed', 'Listing'],
  checkout: ['Carriers', 'Checkout', 'Profile', 'DemoData'],
  receipt: ['Carriers', 'Checkout', 'Orders']
} as const satisfies Record<string, readonly Namespace[]>;

export type PageScope = keyof typeof pages;

function select<T extends object>(source: T, keys: readonly (keyof T)[]) {
  return Object.fromEntries(keys.map(key => [key, source[key]]));
}

export function clientMessages(messages: Dictionary, scope?: PageScope) {
  const names = scope ? pages[scope] : shared;
  const selected = select(messages, names);
  if (scope) return selected;

  // Shared dialogs and navigation need these labels even on a static article.
  const {Profile, Orders, Reviews, Sessions, Viewed, ProductDetail} = messages;
  return {
    ...selected,
    Directory: select(messages.Directory, ['departments', 'retry', 'unavailable']),
    Home: select(messages.Home, ['chooseLanguage', 'language', 'languageShort', 'switchToLight', 'switchToDark',
      'promotions', 'pause', 'play', 'previousPromo', 'nextPromo', 'returns']),
    Store: select(messages.Store, ['loading', 'brandHome', 'menu', 'close', 'backToTop', 'wishlist', 'wishlistCount',
      'catalog', 'delivery', 'returns', 'returnDetails']),
    Profile: {title: Profile.title, account: Profile.account},
    Orders: {title: Orders.title},
    Reviews: {title: Reviews.title},
    Sessions: {title: Sessions.title},
    Viewed: {title: Viewed.title},
    ProductDetail: {findSimilar: ProductDetail.findSimilar}
  };
}

// Only server components read the complete request dictionary.
export function useClientMessages(scope?: PageScope) {
  return clientMessages(useMessages() as Dictionary, scope);
}
