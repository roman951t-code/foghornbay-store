CREATE TABLE "CheckoutDraft" (
    "customerId" UUID PRIMARY KEY,
    "quoteId" UUID NOT NULL,
    "confirmedRevision" BIGINT CHECK ("confirmedRevision" >= 0),
    UNIQUE ("quoteId", "customerId"),
    FOREIGN KEY ("quoteId", "customerId") REFERENCES "CheckoutQuote"(id, "customerId")
        ON DELETE CASCADE ON UPDATE RESTRICT
);

-- The commerce order guard already holds the owner cart and quote locks at this point.
-- Existing historical fixtures predate the interactive checkout flow.
CREATE FUNCTION checkout_require_draft_confirmation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT FROM "CheckoutDraft" WHERE "customerId" = NEW."customerId"
        AND "quoteId" = NEW."quoteId" AND "confirmedRevision" IS DISTINCT FROM NEW."quoteRevision") THEN
        RAISE EXCEPTION 'QUOTE_CONFIRMATION_REQUIRED' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER checkout_order_confirmation BEFORE INSERT ON "Order"
FOR EACH ROW EXECUTE FUNCTION checkout_require_draft_confirmation();
