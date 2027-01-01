BEGIN;

-- Follow the deleted login through its customer, orders and dependent records.
-- Existing rows are not rewritten or removed by this migration.
ALTER TABLE "Customer" DROP CONSTRAINT "Customer_userId_fkey",
    ADD CONSTRAINT "Customer_userId_fkey" FOREIGN KEY ("userId")
    REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE RESTRICT;

ALTER TABLE "CheckoutQuote" DROP CONSTRAINT "CheckoutQuote_customerId_fkey",
    ADD CONSTRAINT "CheckoutQuote_customerId_fkey" FOREIGN KEY ("customerId")
    REFERENCES "Cart" ("customerId") ON DELETE CASCADE ON UPDATE RESTRICT;

ALTER TABLE "Order" DROP CONSTRAINT "Order_customerId_fkey",
    ADD CONSTRAINT "Order_customerId_fkey" FOREIGN KEY ("customerId")
    REFERENCES "Customer" ("id") ON DELETE CASCADE ON UPDATE RESTRICT;

ALTER TABLE "Order" DROP CONSTRAINT "Order_quoteId_customerId_fkey",
    ADD CONSTRAINT "Order_quoteId_customerId_fkey" FOREIGN KEY ("quoteId", "customerId")
    REFERENCES "CheckoutQuote" ("id", "customerId") ON DELETE CASCADE ON UPDATE RESTRICT;

ALTER TABLE "CheckoutItem" DROP CONSTRAINT "CheckoutItem_orderId_quoteId_fkey",
    ADD CONSTRAINT "CheckoutItem_orderId_quoteId_fkey" FOREIGN KEY ("orderId", "quoteId")
    REFERENCES "Order" ("id", "quoteId") ON DELETE CASCADE ON UPDATE RESTRICT;

ALTER TABLE "OrderPayment" DROP CONSTRAINT "OrderPayment_orderId_fkey",
    ADD CONSTRAINT "OrderPayment_orderId_fkey" FOREIGN KEY ("orderId")
    REFERENCES "Order" ("id") ON DELETE CASCADE ON UPDATE RESTRICT;

ALTER TABLE "OrderEvent" DROP CONSTRAINT "OrderEvent_orderId_fkey",
    ADD CONSTRAINT "OrderEvent_orderId_fkey" FOREIGN KEY ("orderId")
    REFERENCES "Order" ("id") ON DELETE CASCADE ON UPDATE RESTRICT;

ALTER TABLE "OrderNotification" DROP CONSTRAINT "OrderNotification_orderId_fkey",
    ADD CONSTRAINT "OrderNotification_orderId_fkey" FOREIGN KEY ("orderId")
    REFERENCES "Order" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The account cascade has already removed its parent login when it reaches the customer.
-- A normal customer, cart or quote deletion cannot erase a placed order.
CREATE FUNCTION commerce_guard_customer_erasure() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT FROM "Order" WHERE "customerId" = OLD.id)
       AND (OLD."userId" IS NULL OR EXISTS (SELECT FROM "User" WHERE id = OLD."userId")) THEN
        RAISE EXCEPTION 'Order history is immutable while its customer exists' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
END;
$$;
CREATE TRIGGER customer_history_retain BEFORE DELETE ON "Customer"
FOR EACH ROW EXECUTE FUNCTION commerce_guard_customer_erasure();

CREATE FUNCTION commerce_guard_receipt_erasure() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT FROM "Customer" WHERE id = OLD."customerId") THEN
        RAISE EXCEPTION 'Order history is immutable while its customer exists' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
END;
$$;
DROP TRIGGER order_history_retain ON "Order";
CREATE TRIGGER order_history_retain BEFORE DELETE ON "Order"
FOR EACH ROW EXECUTE FUNCTION commerce_guard_receipt_erasure();
DROP TRIGGER checkout_quote_guard ON "CheckoutQuote";
CREATE TRIGGER checkout_quote_guard BEFORE INSERT OR UPDATE ON "CheckoutQuote"
FOR EACH ROW EXECUTE FUNCTION checkout_guard_quote();
CREATE TRIGGER checkout_receipt_retain BEFORE DELETE ON "CheckoutQuote"
FOR EACH ROW WHEN (OLD."consumedAt" IS NOT NULL) EXECUTE FUNCTION commerce_guard_receipt_erasure();

CREATE FUNCTION commerce_guard_receipt_child_erasure() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT FROM "Order" o JOIN "Customer" c ON c.id = o."customerId" WHERE o.id = OLD."orderId") THEN
        RAISE EXCEPTION 'Receipt history is immutable while its customer exists' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
END;
$$;
DROP TRIGGER payment_history_retain ON "OrderPayment";
CREATE TRIGGER payment_history_retain BEFORE DELETE ON "OrderPayment"
FOR EACH ROW EXECUTE FUNCTION commerce_guard_receipt_child_erasure();
DROP TRIGGER order_event_immutable ON "OrderEvent";
CREATE TRIGGER order_event_immutable BEFORE UPDATE ON "OrderEvent"
FOR EACH ROW EXECUTE FUNCTION commerce_reject_history_change();
CREATE TRIGGER order_event_retain BEFORE DELETE ON "OrderEvent"
FOR EACH ROW EXECUTE FUNCTION commerce_guard_receipt_child_erasure();

-- Unordered lines still advance the open quote revision. Ordered lines remain frozen.
DROP TRIGGER checkout_item_changed ON "CheckoutItem";
CREATE TRIGGER checkout_item_changed AFTER INSERT OR UPDATE ON "CheckoutItem"
FOR EACH ROW EXECUTE FUNCTION checkout_record_item_change();
CREATE TRIGGER checkout_open_item_removed AFTER DELETE ON "CheckoutItem"
FOR EACH ROW WHEN (OLD."orderId" IS NULL) EXECUTE FUNCTION checkout_record_item_change();
CREATE TRIGGER checkout_receipt_item_retain BEFORE DELETE ON "CheckoutItem"
FOR EACH ROW WHEN (OLD."orderId" IS NOT NULL) EXECUTE FUNCTION commerce_guard_receipt_child_erasure();

COMMIT;
