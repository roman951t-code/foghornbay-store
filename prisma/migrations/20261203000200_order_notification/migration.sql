CREATE TABLE "OrderNotification" (
    "orderId" UUID PRIMARY KEY REFERENCES "Order"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
    "queuedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deliveredAt" TIMESTAMPTZ(3)
);
CREATE INDEX "OrderNotification_deliveredAt_queuedAt_idx" ON "OrderNotification"("deliveredAt", "queuedAt");
