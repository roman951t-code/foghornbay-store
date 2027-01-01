import {getStoreSitemap} from '@/server/content/sitemap';
import {getDatabase} from '@/server/db';

export const dynamic = 'force-dynamic';

export default function sitemap() {
  return getStoreSitemap(getDatabase());
}
