import type {z} from 'zod';
import type {shippingAddress} from './checkout-quote';
import type {Money} from './pricing/money';
import type {DeliveryCarrier} from './delivery';

type CheckoutItemView = {name: string; variantLabel: string | null; sku: string; quantity: number};

export type QuoteView = {
  kind: 'quote'; id: string; revision: string; issuedAt: string; expiresAt: string; confirmed: boolean;
  reason: 'issued' | 'expired' | 'localeChanged' | 'priceChanged' | 'couponRemoved' | 'updated' | 'unchanged';
  address: z.infer<typeof shippingAddress> | null; carrier: DeliveryCarrier; couponCode: string | null;
  subtotal: Money; discount: Money; shipping: Money; total: Money;
  lines: (CheckoutItemView & {variantId: string; slug: string; image: string | null; net: Money})[];
};
export type OrderReceipt = {
  carrier: DeliveryCarrier | null;
  id: string; quoteId: string; placedAt: string; subtotal: Money; total: Money; discount: Money; shipping: Money;
  items: (CheckoutItemView & {amount: Money})[];
};
