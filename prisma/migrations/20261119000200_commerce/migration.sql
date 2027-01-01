BEGIN;

-- CreateEnum
CREATE TYPE "Currency" AS ENUM ('USD', 'UAH');

-- CreateEnum
CREATE TYPE "CheckoutOperation" AS ENUM ('PLACE_ORDER');

-- CreateEnum
CREATE TYPE "OrderStatus" AS ENUM ('PLACED', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "FulfillmentStatus" AS ENUM ('UNFULFILLED', 'SHIPPED', 'DELIVERED');

-- CreateEnum
CREATE TYPE "DemoPaymentStatus" AS ENUM ('PENDING', 'SIMULATED', 'VOIDED');

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "emailVerified" BOOLEAN NOT NULL DEFAULT false,
    "image" TEXT,
    "phoneNumber" TEXT,
    "phoneNumberVerified" BOOLEAN DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Account" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "accessToken" TEXT,
    "refreshToken" TEXT,
    "idToken" TEXT,
    "accessTokenExpiresAt" TIMESTAMP(3),
    "refreshTokenExpiresAt" TIMESTAMP(3),
    "scope" TEXT,
    "password" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Account_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Verification" (
    "id" TEXT NOT NULL,
    "identifier" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Verification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Customer" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "userId" TEXT,
    "firstName" TEXT,
    "lastName" TEXT,
    "middleName" TEXT,

    CONSTRAINT "Customer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerAddress" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "customerId" UUID NOT NULL,
    "countryCode" VARCHAR(2) NOT NULL,
    "city" TEXT NOT NULL,
    "region" TEXT,
    "postalCode" TEXT,
    "addressLine1" TEXT NOT NULL,
    "addressLine2" TEXT,

    CONSTRAINT "CustomerAddress_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WishlistItem" (
    "customerId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WishlistItem_pkey" PRIMARY KEY ("customerId","productId")
);

-- CreateTable
CREATE TABLE "Cart" (
    "customerId" UUID NOT NULL,
    "version" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "Cart_pkey" PRIMARY KEY ("customerId")
);

-- CreateTable
CREATE TABLE "CartLine" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "customerId" UUID NOT NULL,
    "variantId" UUID NOT NULL,
    "quantity" INTEGER NOT NULL,
    "version" BIGINT NOT NULL DEFAULT 1,

    CONSTRAINT "CartLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExchangeRate" (
    "version" SERIAL NOT NULL,
    "usdToUah" DECIMAL(20,8) NOT NULL,
    "recordedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExchangeRate_pkey" PRIMARY KEY ("version")
);

-- CreateTable
CREATE TABLE "CheckoutQuote" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "customerId" UUID NOT NULL,
    "cartVersion" BIGINT NOT NULL,
    "revision" BIGINT NOT NULL DEFAULT 0,
    "locale" "StoreLocale" NOT NULL,
    "currency" "Currency" NOT NULL,
    "fxVersion" INTEGER NOT NULL,
    "issuedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(3) GENERATED ALWAYS AS (
        (("issuedAt" AT TIME ZONE 'UTC') + interval '15 minutes') AT TIME ZONE 'UTC'
    ) STORED NOT NULL,
    "consumedAt" TIMESTAMPTZ(3),
    "shippingAddress" JSONB,
    "shippingMethod" TEXT,
    "shippingMinor" BIGINT NOT NULL DEFAULT 0,
    "couponCode" TEXT,
    "couponDiscountMinor" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "CheckoutQuote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CheckoutItem" (
    "quoteId" UUID NOT NULL,
    "variantId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "cartLineId" UUID NOT NULL,
    "cartLineVersion" BIGINT NOT NULL,
    "sku" TEXT NOT NULL,
    "productName" TEXT NOT NULL,
    "options" JSONB NOT NULL,
    "quantity" INTEGER NOT NULL,
    "baseUnitUsdCents" INTEGER NOT NULL,
    "unitPriceMinor" BIGINT NOT NULL,
    "discountMinor" BIGINT NOT NULL DEFAULT 0,
    "orderId" UUID,

    CONSTRAINT "CheckoutItem_pkey" PRIMARY KEY ("quoteId","variantId")
);

-- CreateTable
CREATE TABLE "Order" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "customerId" UUID NOT NULL,
    "quoteId" UUID NOT NULL,
    "quoteRevision" BIGINT NOT NULL,
    "operation" "CheckoutOperation" NOT NULL DEFAULT 'PLACE_ORDER',
    "idempotencyKey" TEXT NOT NULL,
    "payloadHash" VARCHAR(64) NOT NULL,
    "recipientName" TEXT NOT NULL,
    "contactEmail" TEXT,
    "contactPhone" TEXT,
    "subtotalMinor" BIGINT NOT NULL,
    "discountMinor" BIGINT NOT NULL,
    "totalMinor" BIGINT NOT NULL,
    "placedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" "OrderStatus" NOT NULL DEFAULT 'PLACED',
    "fulfillmentStatus" "FulfillmentStatus" NOT NULL DEFAULT 'UNFULFILLED',

    CONSTRAINT "Order_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderPayment" (
    "orderId" UUID NOT NULL,
    "status" "DemoPaymentStatus" NOT NULL DEFAULT 'PENDING',
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderPayment_pkey" PRIMARY KEY ("orderId")
);

-- CreateTable
CREATE TABLE "OrderEvent" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "orderId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "occurredAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "User_phoneNumber_key" ON "User"("phoneNumber");

-- CreateIndex
CREATE UNIQUE INDEX "Session_token_key" ON "Session"("token");

-- CreateIndex
CREATE INDEX "Session_userId_idx" ON "Session"("userId");

-- CreateIndex
CREATE INDEX "Session_expiresAt_idx" ON "Session"("expiresAt");

-- CreateIndex
CREATE INDEX "Account_userId_idx" ON "Account"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Account_providerId_accountId_key" ON "Account"("providerId", "accountId");

-- CreateIndex
CREATE INDEX "Verification_identifier_idx" ON "Verification"("identifier");

-- CreateIndex
CREATE INDEX "Verification_expiresAt_idx" ON "Verification"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "Customer_userId_key" ON "Customer"("userId");

-- CreateIndex
CREATE INDEX "CustomerAddress_customerId_idx" ON "CustomerAddress"("customerId");

-- CreateIndex
CREATE INDEX "WishlistItem_productId_idx" ON "WishlistItem"("productId");

-- CreateIndex
CREATE INDEX "CartLine_variantId_idx" ON "CartLine"("variantId");

-- CreateIndex
CREATE UNIQUE INDEX "CartLine_customerId_variantId_key" ON "CartLine"("customerId", "variantId");

-- CreateIndex
CREATE INDEX "CheckoutQuote_customerId_expiresAt_idx" ON "CheckoutQuote"("customerId", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "CheckoutQuote_id_customerId_key" ON "CheckoutQuote"("id", "customerId");

-- CreateIndex
CREATE INDEX "CheckoutItem_orderId_idx" ON "CheckoutItem"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "CheckoutItem_quoteId_cartLineId_key" ON "CheckoutItem"("quoteId", "cartLineId");

-- CreateIndex
CREATE UNIQUE INDEX "Order_quoteId_key" ON "Order"("quoteId");

-- CreateIndex
CREATE INDEX "Order_customerId_placedAt_id_idx" ON "Order"("customerId", "placedAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Order_quoteId_customerId_key" ON "Order"("quoteId", "customerId");

-- CreateIndex
CREATE UNIQUE INDEX "Order_id_quoteId_key" ON "Order"("id", "quoteId");

-- CreateIndex
CREATE UNIQUE INDEX "Order_customerId_operation_idempotencyKey_key" ON "Order"("customerId", "operation", "idempotencyKey");

-- CreateIndex
CREATE INDEX "OrderEvent_orderId_occurredAt_id_idx" ON "OrderEvent"("orderId", "occurredAt", "id");

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Account" ADD CONSTRAINT "Account_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Customer" ADD CONSTRAINT "Customer_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "CustomerAddress" ADD CONSTRAINT "CustomerAddress_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WishlistItem" ADD CONSTRAINT "WishlistItem_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WishlistItem" ADD CONSTRAINT "WishlistItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Cart" ADD CONSTRAINT "Cart_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CartLine" ADD CONSTRAINT "CartLine_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Cart"("customerId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CartLine" ADD CONSTRAINT "CartLine_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CheckoutQuote" ADD CONSTRAINT "CheckoutQuote_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Cart"("customerId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "CheckoutQuote" ADD CONSTRAINT "CheckoutQuote_fxVersion_fkey" FOREIGN KEY ("fxVersion") REFERENCES "ExchangeRate"("version") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "CheckoutItem" ADD CONSTRAINT "CheckoutItem_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "CheckoutQuote"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "CheckoutItem" ADD CONSTRAINT "CheckoutItem_orderId_quoteId_fkey" FOREIGN KEY ("orderId", "quoteId") REFERENCES "Order"("id", "quoteId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_quoteId_customerId_fkey" FOREIGN KEY ("quoteId", "customerId") REFERENCES "CheckoutQuote"("id", "customerId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "OrderPayment" ADD CONSTRAINT "OrderPayment_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "OrderEvent" ADD CONSTRAINT "OrderEvent_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "CustomerAddress" ADD CONSTRAINT "CustomerAddress_required_fields"
    CHECK ("countryCode" COLLATE "C" ~ '^[A-Z]{2}$' AND city ~ '[^[:space:]]' AND "addressLine1" ~ '[^[:space:]]');
ALTER TABLE "Cart" ADD CONSTRAINT "Cart_version_nonnegative" CHECK (version >= 0);
ALTER TABLE "CartLine" ADD CONSTRAINT "CartLine_positive" CHECK (quantity > 0 AND version > 0);
ALTER TABLE "ExchangeRate" ADD CONSTRAINT "ExchangeRate_positive"
    CHECK ("usdToUah" > 0 AND "usdToUah" <> 'NaN'::numeric);
ALTER TABLE "CheckoutQuote"
    ADD CONSTRAINT "CheckoutQuote_currency" CHECK ((locale = 'uk' AND currency = 'UAH') OR (locale = 'en' AND currency = 'USD')),
    ADD CONSTRAINT "CheckoutQuote_amounts" CHECK ("shippingMinor" >= 0 AND "couponDiscountMinor" >= 0
        AND ("couponDiscountMinor" = 0 OR ("couponCode" IS NOT NULL AND "couponCode" ~ '[^[:space:]]'))),
    ADD CONSTRAINT "CheckoutQuote_versions" CHECK ("cartVersion" >= 0 AND revision >= 0),
    ADD CONSTRAINT "CheckoutQuote_address" CHECK (
        "shippingAddress" IS NULL OR (
            jsonb_typeof("shippingAddress") = 'object'
            AND "shippingAddress" ?& ARRAY['countryCode', 'city', 'addressLine1']
            AND jsonb_typeof("shippingAddress"->'countryCode') = 'string'
            AND ("shippingAddress"->>'countryCode') COLLATE "C" ~ '^[A-Z]{2}$'
            AND jsonb_typeof("shippingAddress"->'city') = 'string'
            AND ("shippingAddress"->>'city') ~ '[^[:space:]]'
            AND jsonb_typeof("shippingAddress"->'addressLine1') = 'string'
            AND ("shippingAddress"->>'addressLine1') ~ '[^[:space:]]'
        )
    );
ALTER TABLE "CheckoutItem" ADD CONSTRAINT "CheckoutItem_snapshot"
    CHECK (quantity > 0 AND "cartLineVersion" > 0 AND "baseUnitUsdCents" >= 0 AND "unitPriceMinor" >= 0
        AND "discountMinor" BETWEEN 0 AND "unitPriceMinor"::numeric * quantity
        AND sku ~ '[^[:space:]]' AND "productName" ~ '[^[:space:]]' AND catalog_valid_options(options));
ALTER TABLE "Order"
    ADD CONSTRAINT "Order_amounts" CHECK ("quoteRevision" >= 0 AND "subtotalMinor" >= 0 AND "discountMinor" BETWEEN 0 AND "subtotalMinor" AND "totalMinor" >= 0),
    ADD CONSTRAINT "Order_idempotency" CHECK ("idempotencyKey" ~ '[^[:space:]]' AND "payloadHash" COLLATE "C" ~ '^[0-9a-f]{64}$'),
    ADD CONSTRAINT "Order_contact" CHECK ("recipientName" ~ '[^[:space:]]' AND
        (coalesce("contactEmail", '') ~ '[^[:space:]]' OR coalesce("contactPhone", '') ~ '[^[:space:]]'));
ALTER TABLE "OrderEvent" ADD CONSTRAINT "OrderEvent_kind_present" CHECK (kind ~ '[^[:space:]]');

CREATE FUNCTION commerce_reject_history_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION '% history is immutable', TG_TABLE_NAME USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER exchange_rate_immutable BEFORE UPDATE OR DELETE ON "ExchangeRate"
FOR EACH ROW EXECUTE FUNCTION commerce_reject_history_change();
CREATE TRIGGER order_event_immutable BEFORE UPDATE OR DELETE ON "OrderEvent"
FOR EACH ROW EXECUTE FUNCTION commerce_reject_history_change();
-- Only detachment is allowed. A new login cannot inherit a former customer's receipts.
CREATE TRIGGER customer_owner_immutable BEFORE UPDATE OF "userId" ON "Customer"
FOR EACH ROW WHEN (NEW."userId" IS DISTINCT FROM OLD."userId" AND NEW."userId" IS NOT NULL)
EXECUTE FUNCTION commerce_reject_history_change();

CREATE TRIGGER address_owner_immutable BEFORE UPDATE OF "customerId" ON "CustomerAddress"
FOR EACH ROW WHEN (NEW."customerId" IS DISTINCT FROM OLD."customerId") EXECUTE FUNCTION commerce_reject_history_change();
CREATE TRIGGER cart_owner_and_version BEFORE UPDATE ON "Cart"
FOR EACH ROW WHEN (NEW."customerId" IS DISTINCT FROM OLD."customerId" OR NEW.version < OLD.version)
EXECUTE FUNCTION commerce_reject_history_change();

CREATE FUNCTION cart_set_line_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        NEW.version := 1;
    ELSE
        IF (NEW.id, NEW."customerId", NEW."variantId") IS DISTINCT FROM (OLD.id, OLD."customerId", OLD."variantId") THEN
            RAISE EXCEPTION 'Cart line identity is immutable' USING ERRCODE = '23514';
        END IF;
        NEW.version := OLD.version + (NEW.quantity <> OLD.quantity)::integer;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER cart_line_version BEFORE INSERT OR UPDATE ON "CartLine"
FOR EACH ROW EXECUTE FUNCTION cart_set_line_version();

CREATE FUNCTION cart_advance_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP <> 'UPDATE' OR NEW.version <> OLD.version THEN
        UPDATE "Cart" SET version = version + 1
        WHERE "customerId" = CASE WHEN TG_OP = 'DELETE' THEN OLD."customerId" ELSE NEW."customerId" END;
    END IF;
    RETURN NULL;
END;
$$;

CREATE TRIGGER cart_changed AFTER INSERT OR UPDATE OR DELETE ON "CartLine"
FOR EACH ROW EXECUTE FUNCTION cart_advance_version();

CREATE FUNCTION checkout_guard_quote() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."consumedAt" IS NOT NULL THEN
            RAISE EXCEPTION 'A new quote must be open' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
    END IF;
    IF OLD."consumedAt" IS NOT NULL THEN
        RAISE EXCEPTION 'A consumed quote is immutable' USING ERRCODE = '23514';
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    IF (NEW.id, NEW."customerId", NEW.locale, NEW.currency, NEW."fxVersion", NEW."issuedAt")
        IS DISTINCT FROM (OLD.id, OLD."customerId", OLD.locale, OLD.currency, OLD."fxVersion", OLD."issuedAt") THEN
        RAISE EXCEPTION 'Quote owner, locale, currency and FX window are immutable' USING ERRCODE = '23514';
    END IF;
    IF (NEW."cartVersion", NEW."shippingAddress", NEW."shippingMethod", NEW."shippingMinor", NEW."couponCode", NEW."couponDiscountMinor")
        IS DISTINCT FROM (OLD."cartVersion", OLD."shippingAddress", OLD."shippingMethod", OLD."shippingMinor", OLD."couponCode", OLD."couponDiscountMinor") THEN
        NEW.revision := OLD.revision + 1;
    ELSIF NEW.revision <> OLD.revision AND NEW.revision <> OLD.revision + 1 THEN
        RAISE EXCEPTION 'Quote revision must advance by one' USING ERRCODE = '23514';
    END IF;
    IF NEW."consumedAt" IS NOT NULL AND (
        (to_jsonb(NEW) - ARRAY['consumedAt', 'expiresAt']) <> (to_jsonb(OLD) - ARRAY['consumedAt', 'expiresAt']) OR NOT EXISTS (
            SELECT FROM "Order" WHERE "quoteId" = OLD.id AND "placedAt" = NEW."consumedAt"
        )
    ) THEN
        RAISE EXCEPTION 'Only its order can consume a quote' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER checkout_quote_guard BEFORE INSERT OR UPDATE OR DELETE ON "CheckoutQuote"
FOR EACH ROW EXECUTE FUNCTION checkout_guard_quote();

CREATE FUNCTION checkout_record_item_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    target_quote uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD."quoteId" ELSE NEW."quoteId" END;
    buyer uuid;
    quote_currency "Currency";
    rate_version integer;
BEGIN
    -- Claiming a quote attaches its already-priced items, without repricing them.
    IF TG_OP = 'UPDATE' AND OLD."orderId" IS NULL AND NEW."orderId" IS NOT NULL
       AND (to_jsonb(NEW) - 'orderId') = (to_jsonb(OLD) - 'orderId') THEN
        RETURN NULL; -- The composite foreign key requires an order for this exact quote.
    END IF;
    IF (TG_OP <> 'INSERT' AND OLD."orderId" IS NOT NULL) OR (TG_OP <> 'DELETE' AND NEW."orderId" IS NOT NULL)
       OR (TG_OP = 'UPDATE' AND (NEW."quoteId", NEW."variantId") IS DISTINCT FROM (OLD."quoteId", OLD."variantId")) THEN
        RAISE EXCEPTION 'Receipt items and line identity are immutable' USING ERRCODE = '23514';
    END IF;

    IF TG_OP = 'UPDATE' AND NEW IS NOT DISTINCT FROM OLD THEN RETURN NULL; END IF;

    -- A physical update serializes line changes with order creation at every isolation level.
    UPDATE "CheckoutQuote" SET revision = revision + 1 WHERE id = target_quote AND "consumedAt" IS NULL
    RETURNING "customerId", currency, "fxVersion" INTO buyer, quote_currency, rate_version;
    IF NOT FOUND THEN
        IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT FROM "CheckoutQuote" WHERE id = target_quote) THEN
            RETURN NULL; -- Deleting an unused quote also removes its candidate items.
        END IF;
        RAISE EXCEPTION 'A consumed quote is immutable' USING ERRCODE = '23514';
    END IF;
    IF TG_OP <> 'DELETE' AND NOT EXISTS (
        SELECT FROM "CartLine" line JOIN "ProductVariant" sku ON sku.id = line."variantId"
        JOIN "ExchangeRate" fx ON fx.version = rate_version
        WHERE line.id = NEW."cartLineId" AND line."customerId" = buyer AND line."variantId" = NEW."variantId"
          AND line.version = NEW."cartLineVersion" AND line.quantity = NEW.quantity
          AND sku."productId" = NEW."productId" AND sku.sku = NEW.sku AND sku.options = NEW.options
          AND sku."priceUsdCents" = NEW."baseUnitUsdCents"
          AND NEW."unitPriceMinor" = round(sku."priceUsdCents" * CASE WHEN quote_currency = 'USD' THEN 1 ELSE fx."usdToUah" END)
    ) THEN
        RAISE EXCEPTION 'Quote item must match the owned cart line, current SKU and locked unit price' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END;
$$;

CREATE TRIGGER checkout_item_changed AFTER INSERT OR UPDATE OR DELETE ON "CheckoutItem"
FOR EACH ROW EXECUTE FUNCTION checkout_record_item_change();

CREATE FUNCTION checkout_check_order() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    quote "CheckoutQuote"%ROWTYPE;
    current_cart_version bigint;
    gross numeric;
    discounts numeric;
BEGIN
    SELECT cart.version INTO current_cart_version
    FROM "Cart" cart JOIN "Customer" actor ON actor.id = cart."customerId"
    WHERE cart."customerId" = NEW."customerId" AND actor."userId" IS NOT NULL FOR SHARE OF cart, actor;
    IF NOT FOUND THEN RAISE EXCEPTION 'Order requires an active customer account' USING ERRCODE = '23503'; END IF;
    SELECT * INTO quote FROM "CheckoutQuote" WHERE id = NEW."quoteId" AND "customerId" = NEW."customerId" FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Quote must belong to the ordering customer' USING ERRCODE = '23503'; END IF;
    IF quote."consumedAt" IS NOT NULL THEN RAISE EXCEPTION 'Quote already consumed' USING ERRCODE = '23505'; END IF;
    IF current_cart_version IS DISTINCT FROM quote."cartVersion" OR EXISTS (
        SELECT FROM "CheckoutItem" item
        LEFT JOIN "CartLine" line ON line.id = item."cartLineId" AND line."customerId" = NEW."customerId"
        WHERE item."quoteId" = quote.id AND (line.version IS DISTINCT FROM item."cartLineVersion")
    ) THEN RAISE EXCEPTION 'CART_CHANGED' USING ERRCODE = '23514'; END IF;
    IF quote.revision <> NEW."quoteRevision" THEN
        RAISE EXCEPTION 'Quote changed since confirmation' USING ERRCODE = '23514';
    END IF;
    -- A base-price change requires confirmation even if the FX lock is still valid.
    PERFORM sku.id FROM "ProductVariant" sku JOIN "CheckoutItem" item ON item."variantId" = sku.id
    WHERE item."quoteId" = quote.id ORDER BY sku.id FOR SHARE OF sku;
    -- Check the database clock after any wait for the cart, quote or SKU locks.
    NEW."placedAt" := clock_timestamp();
    IF NEW."placedAt" < quote."issuedAt" OR NEW."placedAt" >= quote."expiresAt" THEN
        RAISE EXCEPTION 'QUOTE_EXPIRED' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (
        SELECT FROM "CheckoutItem" item JOIN "ProductVariant" sku ON sku.id = item."variantId"
        WHERE item."quoteId" = quote.id AND sku."priceUsdCents" <> item."baseUnitUsdCents"
    ) THEN RAISE EXCEPTION 'PRICE_CHANGED' USING ERRCODE = '23514'; END IF;
    IF quote."shippingAddress" IS NULL OR coalesce(quote."shippingMethod", '') !~ '[^[:space:]]' THEN
        RAISE EXCEPTION 'Order requires a shipping method and address snapshot' USING ERRCODE = '23514';
    END IF;
    SELECT sum("unitPriceMinor"::numeric * quantity), sum("discountMinor") + quote."couponDiscountMinor"
        INTO gross, discounts FROM "CheckoutItem" WHERE "quoteId" = quote.id;
    IF gross IS NULL OR NEW."subtotalMinor" <> gross OR NEW."discountMinor" <> discounts
       OR NEW."totalMinor" <> gross - discounts + quote."shippingMinor" THEN
        RAISE EXCEPTION 'Order totals must reconcile with the quoted items, discounts and shipping' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER checkout_order_check BEFORE INSERT ON "Order" FOR EACH ROW EXECUTE FUNCTION checkout_check_order();

CREATE FUNCTION checkout_consume_quote() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE "CheckoutQuote" SET "consumedAt" = NEW."placedAt" WHERE id = NEW."quoteId";
    UPDATE "CheckoutItem" SET "orderId" = NEW.id WHERE "quoteId" = NEW."quoteId";
    INSERT INTO "OrderPayment" ("orderId") VALUES (NEW.id);
    INSERT INTO "OrderEvent" ("orderId", kind, "occurredAt") VALUES (NEW.id, 'PLACED', NEW."placedAt");
    RETURN NULL;
END;
$$;

CREATE TRIGGER checkout_order_claim AFTER INSERT ON "Order" FOR EACH ROW EXECUTE FUNCTION checkout_consume_quote();
CREATE TRIGGER order_snapshot_immutable BEFORE UPDATE ON "Order" FOR EACH ROW
WHEN ((to_jsonb(NEW) - ARRAY['status', 'fulfillmentStatus']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'fulfillmentStatus']))
EXECUTE FUNCTION commerce_reject_history_change();
CREATE TRIGGER order_history_retain BEFORE DELETE ON "Order" FOR EACH ROW EXECUTE FUNCTION commerce_reject_history_change();
CREATE TRIGGER payment_owner_immutable BEFORE UPDATE OF "orderId" ON "OrderPayment"
FOR EACH ROW WHEN (NEW."orderId" IS DISTINCT FROM OLD."orderId") EXECUTE FUNCTION commerce_reject_history_change();
CREATE TRIGGER payment_history_retain BEFORE DELETE ON "OrderPayment" FOR EACH ROW EXECUTE FUNCTION commerce_reject_history_change();

COMMIT;
