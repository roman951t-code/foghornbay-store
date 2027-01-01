import {describe, expect, it} from 'vitest';
import en from '../../messages/en.json';
import uk from '../../messages/uk.json';
import {clientMessages, type PageScope} from '@/i18n/client-messages';
import {cardData, cardOffer, type CatalogProduct} from '@/lib/catalog-query';

describe.each([['en', en], ['uk', uk]] as const)('client dictionaries for %s', (_, messages) => {
  const shell = clientMessages(messages);
  it('keeps recovery, account and shopping controls on a static page', () => {
    expect(shell).toMatchObject({
      Auth: messages.Auth, Cart: messages.Cart, Toast: messages.Toast, PageError: messages.PageError,
      Directory: {retry: messages.Directory.retry}, Store: {wishlist: messages.Store.wishlist},
      Home: {returns: messages.Home.returns, chooseLanguage: messages.Home.chooseLanguage},
      Profile: {title: messages.Profile.title, account: messages.Profile.account},
      Orders: {title: messages.Orders.title}, ProductDetail: {findSimilar: messages.ProductDetail.findSimilar}
    });
    expect(shell.Home).not.toHaveProperty('browserTitle');
    expect(shell.Store).not.toHaveProperty('catalogDescription');
    expect(shell.Directory).not.toHaveProperty('searchTitle');
    for (const key of ['Checkout', 'CheckoutErrors', 'AuthEmail', 'Information', 'DemoData', 'Listing', 'Newsletter']) {
      expect(shell).not.toHaveProperty(key);
    }
  });

  it('adds route messages without duplicating shared namespaces', () => {
    const screens: Record<PageScope, string[]> = {
      home: ['PersonalHome', 'Newsletter', 'Orders'],
      listing: ['Listing'], product: ['Carriers', 'ProductDetail', 'Reviews'], wishlist: ['Wishlist', 'Listing', 'Reviews'],
      profile: ['Profile', 'DemoData', 'Checkout'], orders: ['Carriers', 'Orders', 'Checkout', 'Listing'],
      feedback: ['Reviews', 'Listing'], sessions: ['Sessions'], viewed: ['Viewed', 'Listing'],
      checkout: ['Carriers', 'Checkout', 'Profile', 'DemoData'], receipt: ['Carriers', 'Checkout', 'Orders']
    };
    for (const scope of Object.keys(screens) as PageScope[]) {
      const page = clientMessages(messages, scope);
      expect(Object.keys(page).sort()).toEqual(screens[scope].sort());
      for (const key of screens[scope]) expect(page).toHaveProperty(key, messages[key as keyof typeof messages]);
    }
  });
});

it('keeps the buyable offer and limits server card data to display and selection fields', () => {
  const model = {
    id: 'card', slug: 'sample', name: 'Sample', categoryHref: '/c/sample', inStock: true, reviewCount: 1, rating: 5,
    images: ['a', 'b', 'c', 'd'].map(url => ({url, alt: url})), price: {currency: 'USD', minor: '75'},
    variants: [false, true].map((available, index) => ({
      id: String(index), sku: String(index), available, label: null,
      regular: {currency: 'USD' as const, minor: '100'}, price: {currency: 'USD' as const, minor: available ? '95' : '75'}
    }))
  } satisfies CatalogProduct;
  const card = cardData({...model, price: null});
  expect(Object.keys(card).sort()).toEqual(['categoryHref', 'id', 'images', 'inStock', 'name', 'rating', 'reviewCount', 'slug', 'variants']);
  expect(card.images).toEqual(model.images.slice(0, 3));
  expect(cardData({...model, isNew: true}).isNew).toBe(true);
  expect(cardOffer(card)).toEqual(cardOffer(model));
  expect(cardOffer(card).first).toEqual(model.variants[1]);
  const alternative = {...model.variants[1], id: '2', sku: '2', regular: null,
    price: {currency: 'USD' as const, minor: '120'}, quantityPrice: {currency: 'USD' as const, minor: '108'}};
  expect(cardOffer({...card, variants: [...card.variants, alternative]}).quantityPrice).toBeUndefined();
  expect(cardData({...model, inStock: false}).categoryHref).toBe('/c/sample');
});
