import type {QuoteView} from '@/lib/checkout-view';
import {checkoutQuote} from '@/server/checkout/checkout-quote';
import {checkoutError, checkoutPost, checkoutResponse} from '@/server/checkout/http';
import {getCatalogDatabase} from '@/server/catalog/publication';

export async function POST(request: Request) {
  return checkoutPost('/api/checkout/quote', request, async (userId, body) => {
    const result = await checkoutQuote(await getCatalogDatabase(), userId, body);
    if (result.kind === 'quote') {
      // A type check alone would also serialize the internal pricing snapshot.
      const {kind, id, revision, issuedAt, expiresAt, confirmed, reason, address, carrier, couponCode,
        subtotal, discount, shipping, total} = result;
      const lines = result.lines.map(({variantId, name, variantLabel, sku, quantity, slug, image, net}) =>
        ({variantId, name, variantLabel, sku, quantity, slug, image, net}));
      return checkoutResponse({kind, id, revision, issuedAt, expiresAt, confirmed, reason, address, carrier, couponCode,
        subtotal, discount, shipping, total, lines} satisfies QuoteView);
    }
    if (result.kind === 'conflict') return checkoutError(request, 'CART_CHANGED');
    switch (result.code) {
      case 'INSUFFICIENT_STOCK':
      case 'SKU_UNAVAILABLE': return checkoutError(request, 'OUT_OF_STOCK');
      case 'ADDRESS_REQUIRED':
      case 'QUOTE_CONFIRMATION_REQUIRED':
      case 'EMPTY_CART':
      case 'COUPON_INVALID': return checkoutError(request, result.code);
      default: return checkoutError(request, 'UNAVAILABLE');
    }
  });
}
