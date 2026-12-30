-- One read-only snapshot. See docs/DATABASE.md for details.
WITH models AS (
  SELECT p.id, t.locale, EXISTS (
    SELECT FROM "ProductVariant" v WHERE v."productId" = p.id AND v.stock > 0
  ) AS available
  FROM "Product" p JOIN "ProductTranslation" t ON t."productId" = p.id
  WHERE p.status = 'PUBLISHED'
), selections AS (
  -- Preserve empty collections. A model with several available variants counts once.
  SELECT c.slug, t.locale, count(m.id) AS published, count(*) FILTER (WHERE m.available) AS available
  FROM "Collection" c JOIN "CollectionTranslation" t ON t."collectionSlug" = c.slug
  LEFT JOIN "CollectionProduct" cp ON cp."collectionSlug" = c.slug
  LEFT JOIN models m ON m.id = cp."productId" AND m.locale = t.locale
  WHERE t."publishedAt" <= CURRENT_TIMESTAMP
    AND (c."startsAt" IS NULL OR c."startsAt" <= CURRENT_TIMESTAMP)
    AND (c."endsAt" IS NULL OR c."endsAt" > CURRENT_TIMESTAMP)
  GROUP BY c.slug, t.locale
), latest AS (
  SELECT version, "usdToUah", "recordedAt" FROM "ExchangeRate" ORDER BY version DESC LIMIT 1
)
SELECT 'FX' AS section, 'USD/UAH' AS reference, NULL::text AS locale,
       CASE WHEN version IS NULL THEN 'MISSING' ELSE 'REVIEW' END AS state,
       jsonb_build_object('version', version, 'usdToUah', "usdToUah"::text, 'recordedAt', "recordedAt") AS details
FROM (VALUES (1)) AS required(n) LEFT JOIN latest ON true
UNION ALL
SELECT 'CATALOG', 'models', l.locale::text, 'REVIEW',
       jsonb_build_object('published', count(m.id), 'available', count(*) FILTER (WHERE m.available))
FROM (VALUES ('uk'::"StoreLocale"), ('en'::"StoreLocale")) AS l(locale)
LEFT JOIN models m ON m.locale = l.locale GROUP BY l.locale
UNION ALL
SELECT 'COLLECTION', slug, locale::text,
       CASE WHEN published = 0 THEN 'NO_PUBLIC_MODELS' WHEN available = 0 THEN 'EMPTY'
            WHEN available < 3 THEN 'LOW' ELSE 'OK' END,
       jsonb_build_object('published', published, 'available', available)
FROM selections
UNION ALL
SELECT 'SKU', v.sku, NULL,
       CASE WHEN v.stock > 0 THEN 'LOW'
            -- Initial zeroes for the expanded catalog. Match this report to the provisioned data revision.
            WHEN v.sku IN ('FB-PAR-IVR', 'FB-PPH-GRY', 'FB-AXP-BLK', 'FB-AXP-WHT', 'FB-FGT-STD',
                           'FB-PRP-512', 'FB-CVE-64', 'FB-CVE-128', 'FB-MNT-CRM', 'FB-LSC-STD',
                           'FB-CVM-BLU', 'FB-CVM-SND', 'FB-GRD-512', 'FB-GRD-1TB', 'FB-GRD-2TB',
                           'FB-RSV-NVY', 'FB-RSV-SND', 'FB-ORB-SND', 'FB-ORB-GRA', 'FB-NTL-CRM',
                           'FB-TFN-BLACK', 'FB-DCR-CREAM', 'FB-DFC-BLUE', 'FB-DFC-GRAY', 'FB-CRH-IVORY',
                           'FB-ATL-128-GB', 'FB-ATL-256-GB', 'FB-STF-SHORT', 'FB-STF-LONG', 'FB-DWE-1-M',
                           'FB-DWE-2-M', 'FB-STL-SINGLE', 'FB-STL-PAIR', 'FB-PKV-512-GB', 'FB-PKV-1-TB',
                           'FB-PKV-2-TB')
            THEN 'INITIAL_ZERO' ELSE 'ZERO' END,
       jsonb_build_object('product', p.slug, 'stock', v.stock)
FROM "ProductVariant" v JOIN "Product" p ON p.id = v."productId"
WHERE v.stock <= 2 AND EXISTS (SELECT FROM models WHERE id = p.id)
ORDER BY section, reference, locale;
