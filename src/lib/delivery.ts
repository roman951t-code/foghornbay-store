export const deliveryCarriers = ['nova-poshta', 'ukrposhta', 'meest'] as const;
export type DeliveryCarrier = typeof deliveryCarriers[number];
export const defaultCarrier = deliveryCarriers[0];
export const demoRatesUsd = {domestic: 5, international: 15} as const;

export function isDeliveryCarrier(value: unknown): value is DeliveryCarrier {
  return deliveryCarriers.some(carrier => carrier === value);
}
