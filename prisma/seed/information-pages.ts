import type {Prisma} from '../../src/generated/prisma/client';
import {informationPages, type InformationSlug} from '../../src/lib/information-pages';
import en from '../fixtures/demo/pages.en.json';
import uk from '../fixtures/demo/pages.uk.json';
import previousEn from '../fixtures/demo/pages-2026-12-04.en.json';
import previousUk from '../fixtures/demo/pages-2026-12-04.uk.json';

const originalDate = new Date('2026-12-04T00:00:00Z');
const policyDate = new Date('2026-12-15T00:00:00Z');
const policies = ['privacy-policy', 'cookie-policy', 'terms'] as const;

// Match the entire original translation in the write. Never republish a draft or replace an editorial change.
export async function refreshDemoPolicies(tx: Prisma.TransactionClient) {
  let updated = 0;
  for (const locale of ['en', 'uk'] as const) {
    for (const pageSlug of policies) {
      const previous = {en: previousEn, uk: previousUk}[locale][pageSlug];
      const result = await tx.contentPageTranslation.updateMany({
        where: {locale, pageSlug, publishedAt: originalDate, updatedAt: originalDate,
          title: previous.title, sections: {equals: previous.sections}},
        data: {...{en, uk}[locale][pageSlug], updatedAt: policyDate}
      });
      updated += result.count;
    }
  }
  return updated;
}

export async function seedInformationPages(tx: Prisma.TransactionClient) {
  const slugs = Object.keys(informationPages) as InformationSlug[];
  await tx.contentPage.createMany({data: slugs.map(slug => ({slug})), skipDuplicates: true});
  await tx.contentPageTranslation.createMany({
    data: slugs.flatMap(pageSlug => (['en', 'uk'] as const).map(locale => ({
      pageSlug, locale, ...{en, uk}[locale][pageSlug], publishedAt: originalDate,
      updatedAt: policies.some(slug => slug === pageSlug) ? policyDate : originalDate
    }))), skipDuplicates: true
  });
  await refreshDemoPolicies(tx);
  await tx.contentPageLink.createMany({
    data: slugs.flatMap(pageSlug => informationPages[pageSlug].map((relatedSlug, sortOrder) => ({pageSlug, relatedSlug, sortOrder}))),
    skipDuplicates: true
  });
}
