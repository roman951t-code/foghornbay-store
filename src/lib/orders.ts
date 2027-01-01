import type {z} from 'zod';
import type {OrderStatus, FulfillmentStatus, DemoPaymentStatus} from '@/generated/prisma/client';
import type {Money} from './pricing/money';
import type {shippingAddress} from './checkout-quote';

export type HistoryItem = {productId: string; productSlug: string | null; variantId: string; name: string; sku: string; options: string[]; quantity: number;
  unit: Money; discount: Money; amount: Money; image: string | null};
export type HistoryOrder = {
  id: string; placedAt: string; status: OrderStatus; fulfillment: FulfillmentStatus; payment: DemoPaymentStatus | null;
  shippingMethod: string | null; recipient: string; email: string | null; phone: string | null; address: z.infer<typeof shippingAddress> | null; countryName: string | null;
  subtotal: Money; discount: Money; itemDiscount: Money; couponDiscount: Money; shipping: Money; total: Money; coupon: string | null; items: HistoryItem[];
};
export type OrderHistory = {orders: HistoryOrder[]; page: number; pages: number};
export type ReorderedLine = {sku: string; requested: number; added: number; unit: Money | null;
  reason: 'available' | 'unavailable' | 'unpriced' | 'stock' | 'limit'};
export type ReorderResult = {status: 'applied'; lines: ReorderedLine[]} | {status: 'missing' | 'sessionChanged' | 'failed' | 'conflict'};

export type CancellationResult = 'cancelled' | 'ineligible' | 'missing' | 'sessionChanged' | 'failed';

export function customerOrderStage({status, fulfillment, payment}: Pick<HistoryOrder, 'status' | 'fulfillment' | 'payment'>) {
  if (status === 'CANCELLED') return status;
  if (fulfillment !== 'UNFULFILLED') return fulfillment;
  if (status === 'COMPLETED') return status;
  if (payment === 'PENDING') return 'PENDING';
  if (payment === 'SIMULATED') return 'PAID_DEMO';
  return status;
}
