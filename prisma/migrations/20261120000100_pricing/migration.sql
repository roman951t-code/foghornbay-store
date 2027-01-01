BEGIN;
CREATE TABLE "VariantMarkdown" (
    "variantId" UUID PRIMARY KEY REFERENCES "ProductVariant"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "basisPoints" INTEGER NOT NULL CHECK ("basisPoints" BETWEEN 1 AND 10000)
);

CREATE TABLE "Coupon" (
    "code" VARCHAR(64) PRIMARY KEY CHECK ("code" COLLATE "C" ~ '^[A-Z0-9][A-Z0-9_-]{0,63}$'),
    "currency" "Currency" NOT NULL,
    "fixedMinor" BIGINT CHECK ("fixedMinor" > 0),
    "percentBps" INTEGER CHECK ("percentBps" BETWEEN 1 AND 10000),
    "minimumSubtotalMinor" BIGINT NOT NULL DEFAULT 0 CHECK ("minimumSubtotalMinor" >= 0),
    "maxDiscountMinor" BIGINT CHECK ("maxDiscountMinor" > 0),
    "maxUses" INTEGER CHECK ("maxUses" > 0),
    "maxUsesPerCustomer" INTEGER CHECK ("maxUsesPerCustomer" > 0),
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "startsAt" TIMESTAMPTZ(3),
    "endsAt" TIMESTAMPTZ(3),
    CONSTRAINT "Coupon_one_discount" CHECK (num_nonnulls("fixedMinor", "percentBps") = 1),
    CONSTRAINT "Coupon_valid_window" CHECK ("endsAt" > "startsAt")
);

-- Receipts retain the coupon code even if its definition is later retired.
CREATE INDEX "CheckoutQuote_couponCode_idx" ON "CheckoutQuote"("couponCode");
COMMIT;
