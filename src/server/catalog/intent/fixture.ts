import 'server-only';
import type {StoreLocale} from '@/i18n/routing';
import uk from './concepts.uk.json';
import {refreshIndex, type Index, type Candidate} from './ranking';

// Deterministic concept axes for exercising the integration offline. No model or provider.
const en: typeof uk = {
  record: ['microphone', 'podcast', 'record my voice', 'record voices'],
  light: ['lamp', 'monitor light', 'light up', 'illuminate', 'desk light'],
  listen: ['headphone', 'earbud', 'listen to music', 'listen to songs'],
  read: ['e-reader', 'read books', 'read novels'],
  charge: ['power bank', 'charge my phone', 'portable battery']
};
const vocabulary = (Object.keys(en) as (keyof typeof en)[]).map(key => [...en[key], ...uk[key]]);
export const dimensions = vocabulary.length + 1;

export function fixtureVector(text: string) {
  const lower = text.toLowerCase();
  const concepts = vocabulary.map(words => Number(words.some(word => lower.includes(word))));
  // A description can mention a related accessory. Give incidental references less weight.
  const [name, category] = lower.split('\n');
  const primary = vocabulary.some(words => words.some(word => name.includes(word) || category?.includes(word)));
  return [...concepts, category && !primary ? 2 : 0];
}

const snapshots: Record<StoreLocale, Index> = {en: new Map(), uk: new Map()};

export function fixtureIndex(locale: StoreLocale, products: Candidate[]) {
  snapshots[locale] = refreshIndex(snapshots[locale], products, dimensions, fixtureVector);
  return snapshots[locale];
}
