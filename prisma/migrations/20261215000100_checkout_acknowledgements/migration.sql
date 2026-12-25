-- Drain legacy checkout writers first. Their confirmations did not require both acknowledgements.
-- Keep the quote, its revision, the FX window and every committed receipt intact.
UPDATE "CheckoutDraft" AS draft
SET "confirmedRevision" = NULL
FROM "CheckoutQuote" AS quote
WHERE draft."quoteId" = quote.id AND draft."customerId" = quote."customerId"
  AND draft."confirmedRevision" IS NOT NULL AND quote."consumedAt" IS NULL;
