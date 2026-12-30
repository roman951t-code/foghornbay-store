import 'server-only';
import type {Prisma, PrismaClient, StoreLocale} from '@/generated/prisma/client';

function optionEntries(options: Prisma.JsonValue) {
  if (!options || typeof options !== 'object') return [];
  return Object.entries(options).map(([key, value]) =>
    [key, typeof value === 'object' ? JSON.stringify(value) : String(value)] as const);
}

// Resolve only the saved option codes, even if the live SKU now has different options.
export async function readSavedOptionLabels(db: Pick<PrismaClient, 'attributeValue'>, snapshots: Prisma.JsonValue[], locale: StoreLocale) {
  const codes = new Map<string, Set<string>>();
  for (const [key, value] of snapshots.flatMap(optionEntries)) {
    if (!codes.has(key)) codes.set(key, new Set());
    codes.get(key)!.add(value);
  }
  const labels = new Map<string, string>();
  const values = codes.size ? await db.attributeValue.findMany({
    where: {OR: Array.from(codes, ([key, group]) => ({attribute: {code: key}, code: {in: [...group]}}))},
    select: {code: true, translations: {where: {locale}, select: {label: true}},
      attribute: {select: {code: true}}}
  }) : [];
  for (const {attribute, code, translations} of values) {
    const label = translations[0]?.label;
    if (label) labels.set(attribute.code + ': ' + code, label);
  }
  return (options: Prisma.JsonValue) => optionEntries(options).map(([key, value]) => {
    const code = key + ': ' + value;
    return labels.get(code) ?? code;
  });
}
