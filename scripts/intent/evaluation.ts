import en from '../../messages/en.json';
import uk from '../../messages/uk.json';
import examples from './examples.uk.json';
import variations from './variations.uk.json';

const expected = {
  podcast: ['rill-podcast'],
  desk: ['nocturne-lamp', 'arch-task', 'deskbeam'],
  commute: ['pebble-buds', 'pulse-arc', 'hush-fold', 'dot-ceramic', 'tide-fins'],
  reading: ['paperleaf', 'snow-page', 'ink-sleeve'],
  charging: ['reserve-10', 'trail-cell', 'chalk-cell'],
  speaker: ['cove-mini', 'port-ribbon'],
  cable: ['loop-braid', 'dash-weave'],
  unrelated: []
};

const locales = ['en', 'uk'] as const;
type Locale = typeof locales[number];
type Intent = keyof typeof expected;
const prompt = (language: Locale, intent: Intent, term: string) => ({language, intent, term, targets: expected[intent]});
type Batch = {label: string; storefronts: readonly Locale[]; cases: ReturnType<typeof prompt>[]};

// Keep the original mixed-language set and its targets stable for before/after comparisons.
export function evaluationBatches(extended: boolean) {
  const batches: Batch[] = [];
  for (const locale of locales) {
    const copy = locale === 'en' ? en.IntentSearch : uk.IntentSearch;
    const other = locale === 'en' ? 'uk' : 'en';
    batches.push({label: 'original', storefronts: extended ? locales : [locale], cases: [
      prompt(locale, 'podcast', copy.record), prompt(locale, 'desk', copy.light), prompt(locale, 'commute', copy.listen),
      prompt(other, 'reading', locale === 'en' ? examples.books : 'Read books while traveling'),
      prompt(other, 'charging', locale === 'en' ? examples.charge : 'Charge my phone away from an outlet'),
      prompt(locale, 'unrelated', locale === 'en' ? 'Cherry tree seedlings' : examples.unrelated)
    ]});
    if (!extended) continue;
    const extra = locale === 'en' ? {
      podcast: 'I need a studio microphone for recording podcasts',
      commute: 'Enjoy songs on the train without disturbing other passengers',
      charging: 'How can I recharge my smartphone on a hike with no electricity?',
      speaker: 'Portable speaker for music on a trip',
      cable: 'USB-C cable to charge my phone while traveling',
      unrelated: 'Two person camping tent'
    } : variations;
    batches.push({label: 'variation', storefronts: locales, cases: [
      prompt(locale, 'podcast', extra.podcast), prompt(locale, 'commute', extra.commute),
      prompt(locale, 'charging', extra.charging), prompt(locale, 'speaker', extra.speaker),
      prompt(locale, 'cable', extra.cable), prompt(locale, 'unrelated', extra.unrelated)
    ]});
  }
  if (extended) {
    const extra = variations.followup;
    batches.push({label: 'followup', storefronts: locales, cases: [
      prompt('en', 'podcast', 'USB microphone for recording podcast episodes at home'),
      prompt('en', 'commute', 'Music for my daily commute on the subway'),
      prompt('en', 'charging', 'Keep my phone charged when the power is out'),
      prompt('en', 'unrelated', 'Fresh carrots for soup'),
      prompt('uk', 'podcast', extra.podcast), prompt('uk', 'commute', extra.commute),
      prompt('uk', 'charging', extra.charging), prompt('uk', 'unrelated', extra.unrelated)
    ]});
  }
  return batches;
}
