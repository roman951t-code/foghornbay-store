-- Run as the migration owner in a dedicated store database after migrate deploy.
-- The operator provisions store_runtime with CONNECT and login timeouts separately.
BEGIN;
SET LOCAL search_path = pg_catalog, public;
REVOKE CREATE ON SCHEMA public FROM PUBLIC, store_runtime;
GRANT USAGE ON SCHEMA public TO store_runtime;

-- Reapply the approved set after an upgrade or restore. Future tables, the Prisma
-- ledger, StoreSetting and the manual FX sequence receive no runtime grants.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM store_runtime;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM store_runtime;
GRANT SELECT ON
    "Category", "CategoryTranslation", "Product", "ProductTranslation", "ProductVariant",
    "AttributeDefinition", "AttributeDefinitionTranslation", "AttributeValue", "AttributeValueTranslation",
    "ProductAttribute", "ProductMedia", "ProductMediaTranslation", "ExchangeRate", "VariantMarkdown", "Coupon",
    "ContentPage", "ContentPageTranslation", "ContentPageLink", "Collection", "CollectionTranslation",
    "CollectionProduct", "Promotion", "PromotionTranslation"
TO store_runtime;

-- Better Auth owns the login lifecycle. Deleting User invokes the erasure cascade.
GRANT SELECT, INSERT, UPDATE, DELETE ON "User", "Session", "Account", "Verification" TO store_runtime;
GRANT SELECT, INSERT, UPDATE ("firstName", "lastName", "middleName") ON "Customer" TO store_runtime;
-- The populated upgrade rehearsal starts immediately before checkout_profile.
DO $$
BEGIN
    IF EXISTS (SELECT FROM information_schema.columns WHERE table_schema = 'public'
               AND table_name = 'Customer' AND column_name = 'orderEmail') THEN
        GRANT UPDATE ("orderEmail", "orderPhone", "notificationMethod") ON "Customer" TO store_runtime;
    END IF;
END
$$;
GRANT SELECT, INSERT, DELETE, UPDATE ("countryCode", city, region, "postalCode", "addressLine1", "addressLine2")
    ON "CustomerAddress" TO store_runtime;
GRANT SELECT, INSERT, DELETE ON "WishlistItem" TO store_runtime;
GRANT SELECT, INSERT, DELETE, UPDATE (locale, "ratingHalfSteps", comment, advantages, disadvantages, "updatedAt")
    ON "Review" TO store_runtime;
GRANT SELECT, INSERT, UPDATE (subscribed, "updatedAt") ON "NewsletterPreference" TO store_runtime;
GRANT SELECT, INSERT, DELETE, UPDATE ("viewedAt") ON "RecentlyViewedProduct" TO store_runtime;

-- Row locks and invoker-rights triggers need the same column privileges as the app.
GRANT SELECT, INSERT, UPDATE (version) ON "Cart" TO store_runtime;
GRANT SELECT, INSERT ON "CartTransfer" TO store_runtime;
GRANT SELECT, INSERT, DELETE, UPDATE (quantity) ON "CartLine" TO store_runtime;
GRANT SELECT, INSERT, DELETE, UPDATE ("cartVersion", revision, "consumedAt", "shippingAddress",
    "shippingMethod", "shippingMinor", "couponCode", "couponDiscountMinor") ON "CheckoutQuote" TO store_runtime;
GRANT SELECT, INSERT, UPDATE ("quoteId", "confirmedRevision") ON "CheckoutDraft" TO store_runtime;
GRANT SELECT, INSERT, DELETE, UPDATE ("orderId") ON "CheckoutItem" TO store_runtime;
GRANT UPDATE (stock) ON "ProductVariant" TO store_runtime;
GRANT UPDATE ("erasedUses") ON "Coupon" TO store_runtime;
GRANT SELECT, INSERT, UPDATE (status) ON "Order" TO store_runtime;
GRANT SELECT, INSERT, UPDATE (status, "updatedAt") ON "OrderPayment" TO store_runtime;
GRANT SELECT, INSERT ON "OrderEvent" TO store_runtime;
GRANT SELECT, INSERT, DELETE ON "OrderNotification" TO store_runtime;
-- The compatibility rehearsal also runs this file against the 12-migration prefix.
DO $$
BEGIN
    IF to_regclass('public."RequestWindow"') IS NOT NULL THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON "RequestWindow" TO store_runtime;
        REVOKE EXECUTE ON FUNCTION reserve_requests(jsonb) FROM PUBLIC;
        GRANT EXECUTE ON FUNCTION reserve_requests(jsonb) TO store_runtime;
    END IF;
END
$$;
COMMIT;
