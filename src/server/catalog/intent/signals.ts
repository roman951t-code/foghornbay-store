import 'server-only';
import uk from './signals.uk.json';

// English tokens and Ukrainian stems allow the query and catalog to be in different languages.
const en: typeof uk = {
  record: ['record', 'recording', 'produce', 'making'],
  podcast: ['podcast', 'podcasts', 'podcasting'],
  music: ['music', 'song', 'songs', 'audiobook', 'audiobooks'],
  travel: ['travel', 'traveling', 'travelling', 'commute', 'commuting', 'trip', 'road', 'bus', 'train',
    'subway', 'metro', 'plane', 'flight', 'hike', 'hiking', 'camping', 'outdoors'],
  headphones: ['headphones', 'earphones', 'earbuds', 'headset'],
  sharedAudio: ['speaker', 'speakers', 'radio', 'fm', 'stereo'],
  charge: ['charge', 'charged', 'charging', 'recharge', 'recharging'],
  away: ['without', 'away', 'no', 'lack', 'off', 'out', 'outage', 'outages'],
  mains: ['outlet', 'outlets', 'socket', 'sockets', 'electricity', 'mains', 'grid', 'power'],
  accessory: ['cable', 'cables', 'cord', 'adapter', 'pad', 'stand', 'dock'],
  powerBank: ['powerbank', 'powerbanks']
};

export const tokens = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

function has(words: string[], key: keyof typeof en) {
  return words.some(word => en[key].includes(word) ||
    uk[key].some(stem => stem.length < 4 ? word === stem : word.startsWith(stem)));
}

// Two independent clues are required to favor a product type. Only titles and categories
// qualify, so a mention of a connected accessory in a description cannot earn the boost.
export function preferredType(words: string[]) {
  const travel = has(words, 'travel');
  if (has(words, 'podcast') && has(words, 'record')) return (title: string[]) => has(title, 'podcast');
  if (travel && has(words, 'music') && !has(words, 'sharedAudio')) {
    return (title: string[]) => has(title, 'headphones');
  }
  const offGrid = has(words, 'mains') && has(words, 'away');
  if ((travel || offGrid) && has(words, 'charge') && !has(words, 'accessory')) {
    return (title: string[]) => has(title, 'powerBank') ||
      title.some((word, i) => word === 'power' && ['bank', 'banks'].includes(title[i + 1]));
  }
  return null;
}
