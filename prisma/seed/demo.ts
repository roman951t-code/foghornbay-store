import type {PrismaClient} from '../../src/generated/prisma/client';
import {loadDemoCatalog} from './fixtures';
import {seedCatalog} from './catalog';
import {storefrontExamples} from './storefront-examples';

export {demoId} from './catalog';

export async function seedDemoCatalog(db: PrismaClient, adoptStock = false) {
  const {data, examples} = storefrontExamples(await loadDemoCatalog());
  return seedCatalog(db, data, 'demo', examples, adoptStock);
}
