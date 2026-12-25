import 'server-only';
import type {PrismaClient, StoreLocale} from '@/generated/prisma/client';
import type {PersonalHomeData} from '@/lib/personal-home';
import {money} from '@/lib/pricing/money';
import {getRecentlyViewed} from './recently-viewed';

export async function readPersonalHome(db: PrismaClient, owner: string, locale: StoreLocale): Promise<PersonalHomeData> {
  const [history, order] = await Promise.all([
    getRecentlyViewed(db, owner, locale),
    db.order.findFirst({
      where: {customer: {userId: owner}},
      orderBy: [{placedAt: 'desc'}, {id: 'desc'}],
      select: {id: true, placedAt: true, status: true, totalMinor: true, quote: {select: {currency: true}}}
    })
  ]);
  return {
    recentlyViewed: history.products.slice(0, 10),
    latestOrder: order && {
      id: order.id, placedAt: order.placedAt.toISOString(), status: order.status,
      total: money(order.quote.currency, order.totalMinor)
    }
  };
}
