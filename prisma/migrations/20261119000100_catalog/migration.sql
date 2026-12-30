BEGIN;

-- CreateEnum
CREATE TYPE "StoreLocale" AS ENUM ('uk', 'en');

-- CreateEnum
CREATE TYPE "ProductStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED');

-- CreateTable
CREATE TABLE "Category" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "parentId" UUID,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "slugUk" TEXT NOT NULL,
    "slugEn" TEXT NOT NULL,

    CONSTRAINT "Category_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CategoryTranslation" (
    "categoryId" UUID NOT NULL,
    "locale" "StoreLocale" NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,

    CONSTRAINT "CategoryTranslation_pkey" PRIMARY KEY ("categoryId","locale")
);

-- CreateTable
CREATE TABLE "Product" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "slug" TEXT NOT NULL,
    "status" "ProductStatus" NOT NULL DEFAULT 'DRAFT',
    "primaryCategoryId" UUID NOT NULL,
    "defaultVariantId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Product_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductTranslation" (
    "productId" UUID NOT NULL,
    "locale" "StoreLocale" NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,

    CONSTRAINT "ProductTranslation_pkey" PRIMARY KEY ("productId","locale")
);

-- CreateTable
CREATE TABLE "ProductVariant" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "productId" UUID NOT NULL,
    "sku" TEXT NOT NULL,
    "gtin" TEXT,
    "priceUsdCents" INTEGER NOT NULL,
    "stock" INTEGER NOT NULL,
    "options" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "ProductVariant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AttributeDefinition" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" TEXT NOT NULL,

    CONSTRAINT "AttributeDefinition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AttributeDefinitionTranslation" (
    "attributeId" UUID NOT NULL,
    "locale" "StoreLocale" NOT NULL,
    "name" TEXT NOT NULL,

    CONSTRAINT "AttributeDefinitionTranslation_pkey" PRIMARY KEY ("attributeId","locale")
);

-- CreateTable
CREATE TABLE "AttributeValue" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "attributeId" UUID NOT NULL,
    "code" TEXT NOT NULL,

    CONSTRAINT "AttributeValue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AttributeValueTranslation" (
    "valueId" UUID NOT NULL,
    "locale" "StoreLocale" NOT NULL,
    "label" TEXT NOT NULL,

    CONSTRAINT "AttributeValueTranslation_pkey" PRIMARY KEY ("valueId","locale")
);

-- CreateTable
CREATE TABLE "ProductAttribute" (
    "productId" UUID NOT NULL,
    "valueId" UUID NOT NULL,

    CONSTRAINT "ProductAttribute_pkey" PRIMARY KEY ("productId","valueId")
);

-- CreateTable
CREATE TABLE "ProductMedia" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "productId" UUID NOT NULL,
    "url" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ProductMedia_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductMediaTranslation" (
    "mediaId" UUID NOT NULL,
    "locale" "StoreLocale" NOT NULL,
    "alt" TEXT NOT NULL,

    CONSTRAINT "ProductMediaTranslation_pkey" PRIMARY KEY ("mediaId","locale")
);

-- CreateIndex
CREATE INDEX "Category_parentId_sortOrder_id_idx" ON "Category"("parentId", "sortOrder", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Category_parentId_slugUk_key" ON "Category"("parentId", "slugUk") NULLS NOT DISTINCT;

-- CreateIndex
CREATE UNIQUE INDEX "Category_parentId_slugEn_key" ON "Category"("parentId", "slugEn") NULLS NOT DISTINCT;

-- CreateIndex
CREATE UNIQUE INDEX "Product_slug_key" ON "Product"("slug");

-- CreateIndex
CREATE INDEX "Product_primaryCategoryId_status_id_idx" ON "Product"("primaryCategoryId", "status", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ProductVariant_sku_key" ON "ProductVariant"("sku");

-- CreateIndex
CREATE UNIQUE INDEX "ProductVariant_productId_id_key" ON "ProductVariant"("productId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ProductVariant_productId_options_key" ON "ProductVariant"("productId", "options");

-- CreateIndex
CREATE UNIQUE INDEX "AttributeDefinition_code_key" ON "AttributeDefinition"("code");

-- CreateIndex
CREATE UNIQUE INDEX "AttributeValue_attributeId_code_key" ON "AttributeValue"("attributeId", "code");

-- CreateIndex
CREATE INDEX "ProductAttribute_valueId_productId_idx" ON "ProductAttribute"("valueId", "productId");

-- CreateIndex
CREATE INDEX "ProductMedia_productId_sortOrder_id_idx" ON "ProductMedia"("productId", "sortOrder", "id");

-- AddForeignKey
ALTER TABLE "Category" ADD CONSTRAINT "Category_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "Category"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "CategoryTranslation" ADD CONSTRAINT "CategoryTranslation_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "Category"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Product" ADD CONSTRAINT "Product_primaryCategoryId_fkey" FOREIGN KEY ("primaryCategoryId") REFERENCES "Category"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Product" ADD CONSTRAINT "Product_id_defaultVariantId_fkey" FOREIGN KEY ("id", "defaultVariantId") REFERENCES "ProductVariant"("productId", "id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

-- AddForeignKey
ALTER TABLE "ProductTranslation" ADD CONSTRAINT "ProductTranslation_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductVariant" ADD CONSTRAINT "ProductVariant_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AttributeDefinitionTranslation" ADD CONSTRAINT "AttributeDefinitionTranslation_attributeId_fkey" FOREIGN KEY ("attributeId") REFERENCES "AttributeDefinition"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AttributeValue" ADD CONSTRAINT "AttributeValue_attributeId_fkey" FOREIGN KEY ("attributeId") REFERENCES "AttributeDefinition"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AttributeValueTranslation" ADD CONSTRAINT "AttributeValueTranslation_valueId_fkey" FOREIGN KEY ("valueId") REFERENCES "AttributeValue"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductAttribute" ADD CONSTRAINT "ProductAttribute_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductAttribute" ADD CONSTRAINT "ProductAttribute_valueId_fkey" FOREIGN KEY ("valueId") REFERENCES "AttributeValue"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductMedia" ADD CONSTRAINT "ProductMedia_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductMediaTranslation" ADD CONSTRAINT "ProductMediaTranslation_mediaId_fkey" FOREIGN KEY ("mediaId") REFERENCES "ProductMedia"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Paths are assembled from parent links. Lock every ancestor until commit so a
-- concurrent move cannot change a checked path underneath this transaction.
CREATE FUNCTION catalog_check_category_parent() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    ancestor_id UUID := NEW."parentId";
BEGIN
    WHILE ancestor_id IS NOT NULL LOOP
        IF ancestor_id = NEW.id THEN
            RAISE EXCEPTION 'A category cannot be its own ancestor'
                USING ERRCODE = '23514', CONSTRAINT = 'Category_acyclic';
        END IF;
        SELECT "parentId" INTO ancestor_id
        FROM "Category" WHERE id = ancestor_id FOR SHARE;
    END LOOP;
    RETURN NEW;
END;
$$;

CREATE TRIGGER category_check_parent
BEFORE INSERT OR UPDATE OF "parentId" ON "Category"
FOR EACH ROW EXECUTE FUNCTION catalog_check_category_parent();

CREATE FUNCTION catalog_valid_path_segment(segment TEXT) RETURNS BOOLEAN
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
    SELECT segment <> '' AND segment NOT IN ('.', '..')
        AND segment !~ '[[:space:][:cntrl:]/?#%]' AND strpos(segment, chr(92)) = 0
        AND segment IS NFC NORMALIZED;
$$;

ALTER TABLE "Category" ADD CONSTRAINT "Category_slugs_valid"
    CHECK (catalog_valid_path_segment("slugUk") AND catalog_valid_path_segment("slugEn"));
ALTER TABLE "CategoryTranslation" ADD CONSTRAINT "CategoryTranslation_name_present"
    CHECK (name ~ '[^[:space:]]');

-- The composite foreign key checks ownership of the selected SKU. A deferred
-- check allows a product and its first variant to be created in one transaction.
ALTER TABLE "Product" ADD CONSTRAINT "Product_published_variant"
    CHECK (status <> 'PUBLISHED' OR "defaultVariantId" IS NOT NULL);
ALTER TABLE "Product" ADD CONSTRAINT "Product_slug_valid"
    CHECK (slug COLLATE "C" ~ '^[a-z0-9]+(-[a-z0-9]+)*$');
ALTER TABLE "ProductTranslation" ADD CONSTRAINT "ProductTranslation_copy_present"
    CHECK (name ~ '[^[:space:]]' AND description ~ '[^[:space:]]');

-- JSONB compares objects independent of key order. Restrict each option to a
-- stable code pair so casing and whitespace cannot disguise the same selection.
CREATE FUNCTION catalog_valid_options(options JSONB) RETURNS BOOLEAN
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
    SELECT CASE WHEN jsonb_typeof(options) = 'object' THEN NOT EXISTS (
        SELECT 1 FROM jsonb_each(options) AS entry(code, value)
        WHERE code COLLATE "C" !~ '^[a-z0-9]+(-[a-z0-9]+)*$'
           OR jsonb_typeof(value) <> 'string'
           OR (value #>> '{}') COLLATE "C" !~ '^[a-z0-9]+(-[a-z0-9]+)*$'
    ) ELSE false END;
$$;

ALTER TABLE "ProductVariant"
    ADD CONSTRAINT "ProductVariant_stock_nonnegative" CHECK (stock >= 0),
    ADD CONSTRAINT "ProductVariant_price_nonnegative" CHECK ("priceUsdCents" >= 0),
    ADD CONSTRAINT "ProductVariant_sku_valid" CHECK (sku ~ '[^[:space:]]' AND sku !~ '^[[:space:]]|[[:space:]]$'),
    ADD CONSTRAINT "ProductVariant_gtin_valid" CHECK (gtin IS NULL OR gtin COLLATE "C" ~ '^[0-9]+$'),
    ADD CONSTRAINT "ProductVariant_options_valid" CHECK (catalog_valid_options(options));

ALTER TABLE "AttributeDefinition" ADD CONSTRAINT "AttributeDefinition_code_valid"
    CHECK (code COLLATE "C" ~ '^[a-z0-9]+(-[a-z0-9]+)*$');
ALTER TABLE "AttributeValue" ADD CONSTRAINT "AttributeValue_code_valid"
    CHECK (code COLLATE "C" ~ '^[a-z0-9]+(-[a-z0-9]+)*$');
ALTER TABLE "AttributeDefinitionTranslation" ADD CONSTRAINT "AttributeDefinitionTranslation_name_present"
    CHECK (name ~ '[^[:space:]]');
ALTER TABLE "AttributeValueTranslation" ADD CONSTRAINT "AttributeValueTranslation_label_present"
    CHECK (label ~ '[^[:space:]]');
ALTER TABLE "ProductMedia" ADD CONSTRAINT "ProductMedia_url_present" CHECK (url ~ '[^[:space:]]');
ALTER TABLE "ProductMediaTranslation" ADD CONSTRAINT "ProductMediaTranslation_alt_present"
    CHECK (alt ~ '[^[:space:]]');

COMMIT;
