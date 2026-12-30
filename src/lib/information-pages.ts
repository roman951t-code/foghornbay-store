export const informationPages = {
  'about-us': [
    'faq',
    'shipping-terms'
  ],
  'faq': [
    'return-refund',
    'shipping-terms',
    'guarantee'
  ],
  'guarantee': [
    'return-refund',
    'faq'
  ],
  'shipping-terms': [
    'faq',
    'return-refund'
  ],
  'return-refund': [
    'guarantee',
    'faq',
    'shipping-terms'
  ],
  'public-offer': [
    'terms',
    'shipping-terms',
    'return-refund'
  ],
  'terms': [
    'public-offer',
    'privacy-policy',
    'shipping-terms'
  ],
  'privacy-policy': [
    'cookie-policy',
    'terms'
  ],
  'cookie-policy': [
    'privacy-policy',
    'terms'
  ]
} as const;

export type InformationSlug = keyof typeof informationPages;

export function isInformationSlug(value: string): value is InformationSlug {
  return Object.hasOwn(informationPages, value);
}
