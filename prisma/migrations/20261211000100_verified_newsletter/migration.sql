-- Existing opt-ins without a verified contact need fresh consent after verification.
UPDATE "NewsletterPreference" AS preference
SET subscribed = false, "updatedAt" = CURRENT_TIMESTAMP
FROM "User" AS shopper
WHERE shopper.id = preference."userId" AND preference.subscribed
  AND (NOT shopper."emailVerified" OR lower(shopper.email) LIKE '%@phone.store.invalid');
