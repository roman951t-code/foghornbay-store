BEGIN;

-- Global coupon limits survive account erasure without storing a shopper or order identifier.
ALTER TABLE "Coupon" ADD COLUMN "erasedUses" INTEGER NOT NULL DEFAULT 0 CHECK ("erasedUses" >= 0);

CREATE FUNCTION count_erased_coupon_use() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE "Coupon" SET "erasedUses" = "erasedUses" + 1 WHERE code = OLD."couponCode";
    RETURN OLD;
END;
$$;
CREATE TRIGGER count_erased_coupon_use AFTER DELETE ON "CheckoutQuote"
FOR EACH ROW WHEN (OLD."consumedAt" IS NOT NULL AND OLD."couponDiscountMinor" > 0 AND OLD."couponCode" IS NOT NULL)
EXECUTE FUNCTION count_erased_coupon_use();

COMMIT;
