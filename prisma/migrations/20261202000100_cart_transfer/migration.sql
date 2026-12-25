-- Keep a guest batch and its result identifiable after a lost acknowledgement.
CREATE TABLE "CartTransfer" (
    "id" UUID PRIMARY KEY,
    "customerId" UUID NOT NULL REFERENCES "Cart"("customerId") ON DELETE CASCADE ON UPDATE CASCADE,
    "payloadHash" TEXT NOT NULL,
    "applied" JSONB NOT NULL
);

CREATE INDEX "CartTransfer_customerId_idx" ON "CartTransfer"("customerId");
