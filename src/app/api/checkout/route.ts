import {committedReceipt, placeOrder, reconcileRejectedOrder} from '@/server/checkout/place-order';
import {checkoutError, checkoutPost, checkoutResponse} from '@/server/checkout/http';
import {getDatabase} from '@/server/db';
import {getCatalogDatabase} from '@/server/catalog/publication';

export async function POST(request: Request) {
  return checkoutPost('/api/checkout', request, async (userId, body) => {
    const key = request.headers.get('idempotency-key');
    const result = await placeOrder(await getCatalogDatabase(), userId, key, body);
    if (result.kind === 'rejected' && result.code !== 'IDEMPOTENCY_CONFLICT' &&
        request.headers.get('x-checkout-user') === userId) {
      const outcome = await reconcileRejectedOrder(getDatabase(), userId, key, body);
      if (outcome.kind === 'replay') return checkoutResponse({orderId: outcome.orderId});
      if (outcome.kind === 'not-placed') {
        // The authenticated shopper has an active draft. Do not disclose any other owner's quote.
        const code = result.code === 'FORBIDDEN' ? 'QUOTE_SUPERSEDED' : result.code;
        return checkoutError(request, code, 409, {'X-Checkout-Outcome': outcome.kind});
      }
    }
    if (result.kind === 'rejected') return checkoutError(request, result.code);
    return checkoutResponse({orderId: result.orderId}, result.kind === 'placed' ? 201 : 200);
  }, async (userId, body) => {
    const orderId = await committedReceipt(getDatabase(), userId, request.headers.get('idempotency-key'), body);
    return orderId ? checkoutResponse({orderId}) : null;
  });
}
