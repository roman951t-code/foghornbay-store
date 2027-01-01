BEGIN;

-- CreateEnum
CREATE TYPE "ReviewStatus" AS ENUM ('PENDING', 'PUBLISHED', 'HIDDEN');

-- CreateTable
CREATE TABLE "ContentPage" (
    "slug" TEXT NOT NULL,

    CONSTRAINT "ContentPage_pkey" PRIMARY KEY ("slug")
);

-- CreateTable
CREATE TABLE "ContentPageTranslation" (
    "pageSlug" TEXT NOT NULL,
    "locale" "StoreLocale" NOT NULL,
    "title" TEXT NOT NULL,
    "sections" JSONB NOT NULL DEFAULT '[]',
    "publishedAt" TIMESTAMPTZ(3),
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ContentPageTranslation_pkey" PRIMARY KEY ("pageSlug","locale")
);

-- CreateTable
CREATE TABLE "ContentPageLink" (
    "pageSlug" TEXT NOT NULL,
    "relatedSlug" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ContentPageLink_pkey" PRIMARY KEY ("pageSlug","relatedSlug")
);

-- CreateTable
CREATE TABLE "Collection" (
    "slug" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "startsAt" TIMESTAMPTZ(3),
    "endsAt" TIMESTAMPTZ(3),

    CONSTRAINT "Collection_pkey" PRIMARY KEY ("slug")
);

-- CreateTable
CREATE TABLE "CollectionTranslation" (
    "collectionSlug" TEXT NOT NULL,
    "locale" "StoreLocale" NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "publishedAt" TIMESTAMPTZ(3),

    CONSTRAINT "CollectionTranslation_pkey" PRIMARY KEY ("collectionSlug","locale")
);

-- CreateTable
CREATE TABLE "CollectionProduct" (
    "collectionSlug" TEXT NOT NULL,
    "productId" UUID NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "CollectionProduct_pkey" PRIMARY KEY ("collectionSlug","productId")
);

-- CreateTable
CREATE TABLE "Promotion" (
    "slug" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "startsAt" TIMESTAMPTZ(3),
    "endsAt" TIMESTAMPTZ(3),
    "collectionSlug" TEXT,

    CONSTRAINT "Promotion_pkey" PRIMARY KEY ("slug")
);

-- CreateTable
CREATE TABLE "PromotionTranslation" (
    "promotionSlug" TEXT NOT NULL,
    "locale" "StoreLocale" NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "actionLabel" TEXT NOT NULL,
    "publishedAt" TIMESTAMPTZ(3),

    CONSTRAINT "PromotionTranslation_pkey" PRIMARY KEY ("promotionSlug","locale")
);

-- CreateTable
CREATE TABLE "Review" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "customerId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "locale" "StoreLocale" NOT NULL,
    "ratingHalfSteps" SMALLINT NOT NULL,
    "comment" VARCHAR(500) NOT NULL,
    "advantages" VARCHAR(200),
    "disadvantages" VARCHAR(200),
    "status" "ReviewStatus" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Review_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NewsletterPreference" (
    "userId" TEXT NOT NULL,
    "subscribed" BOOLEAN NOT NULL,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NewsletterPreference_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "RecentlyViewedProduct" (
    "userId" TEXT NOT NULL,
    "productId" UUID NOT NULL,
    "viewedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RecentlyViewedProduct_pkey" PRIMARY KEY ("userId","productId")
);

-- CreateIndex
CREATE INDEX "ContentPageTranslation_locale_publishedAt_idx" ON "ContentPageTranslation"("locale", "publishedAt");

-- CreateIndex
CREATE INDEX "ContentPageLink_relatedSlug_idx" ON "ContentPageLink"("relatedSlug");

-- CreateIndex
CREATE INDEX "CollectionTranslation_locale_publishedAt_idx" ON "CollectionTranslation"("locale", "publishedAt");

-- CreateIndex
CREATE INDEX "CollectionProduct_productId_idx" ON "CollectionProduct"("productId");

-- CreateIndex
CREATE INDEX "CollectionProduct_collectionSlug_sortOrder_productId_idx" ON "CollectionProduct"("collectionSlug", "sortOrder", "productId");

-- CreateIndex
CREATE INDEX "Promotion_collectionSlug_idx" ON "Promotion"("collectionSlug");

-- CreateIndex
CREATE INDEX "PromotionTranslation_locale_publishedAt_idx" ON "PromotionTranslation"("locale", "publishedAt");

-- CreateIndex
CREATE INDEX "Review_customerId_createdAt_id_idx" ON "Review"("customerId", "createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "Review_productId_status_createdAt_id_idx" ON "Review"("productId", "status", "createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "Review_customerId_productId_key" ON "Review"("customerId", "productId");

-- CreateIndex
CREATE INDEX "RecentlyViewedProduct_userId_viewedAt_productId_idx" ON "RecentlyViewedProduct"("userId", "viewedAt" DESC, "productId");

-- CreateIndex
CREATE INDEX "RecentlyViewedProduct_productId_idx" ON "RecentlyViewedProduct"("productId");

-- AddForeignKey
ALTER TABLE "ContentPageTranslation" ADD CONSTRAINT "ContentPageTranslation_pageSlug_fkey" FOREIGN KEY ("pageSlug") REFERENCES "ContentPage"("slug") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContentPageLink" ADD CONSTRAINT "ContentPageLink_pageSlug_fkey" FOREIGN KEY ("pageSlug") REFERENCES "ContentPage"("slug") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContentPageLink" ADD CONSTRAINT "ContentPageLink_relatedSlug_fkey" FOREIGN KEY ("relatedSlug") REFERENCES "ContentPage"("slug") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CollectionTranslation" ADD CONSTRAINT "CollectionTranslation_collectionSlug_fkey" FOREIGN KEY ("collectionSlug") REFERENCES "Collection"("slug") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CollectionProduct" ADD CONSTRAINT "CollectionProduct_collectionSlug_fkey" FOREIGN KEY ("collectionSlug") REFERENCES "Collection"("slug") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CollectionProduct" ADD CONSTRAINT "CollectionProduct_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Promotion" ADD CONSTRAINT "Promotion_collectionSlug_fkey" FOREIGN KEY ("collectionSlug") REFERENCES "Collection"("slug") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PromotionTranslation" ADD CONSTRAINT "PromotionTranslation_promotionSlug_fkey" FOREIGN KEY ("promotionSlug") REFERENCES "Promotion"("slug") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Review" ADD CONSTRAINT "Review_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Review" ADD CONSTRAINT "Review_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "NewsletterPreference" ADD CONSTRAINT "NewsletterPreference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecentlyViewedProduct" ADD CONSTRAINT "RecentlyViewedProduct_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecentlyViewedProduct" ADD CONSTRAINT "RecentlyViewedProduct_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The page body and table of contents share the same ordered sections.
CREATE FUNCTION content_valid_sections(sections jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
BEGIN
    IF jsonb_typeof(sections) <> 'array' THEN RETURN false; END IF;
    RETURN NOT EXISTS (
        SELECT FROM jsonb_array_elements(sections) AS section(item)
        WHERE (CASE WHEN jsonb_typeof(item) = 'object' THEN
            item - ARRAY['anchor', 'heading', 'body'] = '{}'::jsonb
            AND jsonb_typeof(item->'anchor') = 'string'
            AND (item->>'anchor') COLLATE "C" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
            AND jsonb_typeof(item->'heading') = 'string' AND item->>'heading' ~ '[^[:space:]]'
            AND jsonb_typeof(item->'body') = 'string' AND item->>'body' ~ '[^[:space:]]'
            ELSE false END) IS NOT TRUE
    ) AND NOT EXISTS (
        SELECT FROM jsonb_array_elements(sections) AS section(item)
        GROUP BY item->>'anchor' HAVING count(*) > 1
    );
END;
$$;

ALTER TABLE "ContentPage" ADD CONSTRAINT "ContentPage_slug" CHECK (slug COLLATE "C" ~ '^[a-z0-9]+(-[a-z0-9]+)*$');
ALTER TABLE "ContentPageTranslation"
    ADD CONSTRAINT "ContentPageTranslation_sections" CHECK (content_valid_sections(sections)),
    ADD CONSTRAINT "ContentPageTranslation_public_copy" CHECK ("publishedAt" IS NULL OR (title ~ '[^[:space:]]' AND sections <> '[]'::jsonb));
ALTER TABLE "ContentPageLink" ADD CONSTRAINT "ContentPageLink_distinct" CHECK ("pageSlug" <> "relatedSlug");

ALTER TABLE "Collection"
    ADD CONSTRAINT "Collection_slug" CHECK (slug COLLATE "C" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    ADD CONSTRAINT "Collection_window" CHECK ("startsAt" IS NULL OR "endsAt" IS NULL OR "startsAt" < "endsAt");
ALTER TABLE "CollectionTranslation" ADD CONSTRAINT "CollectionTranslation_public_copy"
    CHECK ("publishedAt" IS NULL OR (title ~ '[^[:space:]]' AND description ~ '[^[:space:]]'));
ALTER TABLE "Promotion"
    ADD CONSTRAINT "Promotion_slug" CHECK (slug COLLATE "C" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    ADD CONSTRAINT "Promotion_window" CHECK ("startsAt" IS NULL OR "endsAt" IS NULL OR "startsAt" < "endsAt");
ALTER TABLE "PromotionTranslation" ADD CONSTRAINT "PromotionTranslation_public_copy"
    CHECK ("publishedAt" IS NULL OR (title ~ '[^[:space:]]' AND description ~ '[^[:space:]]' AND "actionLabel" ~ '[^[:space:]]'));

ALTER TABLE "Review"
    ADD CONSTRAINT "Review_rating" CHECK ("ratingHalfSteps" BETWEEN 2 AND 10),
    ADD CONSTRAINT "Review_comment" CHECK (char_length(regexp_replace(comment, '^[[:space:]]+|[[:space:]]+$', '', 'g')) >= 5);

CREATE FUNCTION review_check_author() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        PERFORM id FROM "Customer" WHERE id = NEW."customerId" AND "userId" IS NOT NULL FOR SHARE;
        IF NOT FOUND THEN RAISE EXCEPTION 'Review requires an active customer' USING ERRCODE = '23503'; END IF;
    ELSIF (NEW.id, NEW."customerId", NEW."productId") IS DISTINCT FROM (OLD.id, OLD."customerId", OLD."productId") THEN
        RAISE EXCEPTION 'Review identity, author and product are fixed' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER review_author BEFORE INSERT OR UPDATE OF id, "customerId", "productId" ON "Review"
FOR EACH ROW EXECUTE FUNCTION review_check_author();

COMMIT;
