CREATE TYPE "NotificationMethod" AS ENUM ('email', 'phone');

-- Sign-in credentials and verification stay on User.
ALTER TABLE "Customer"
  ADD COLUMN "orderEmail" TEXT,
  ADD COLUMN "orderPhone" TEXT,
  ADD COLUMN "notificationMethod" "NotificationMethod";

-- Leave previously queued demo confirmations unchanged.
ALTER TABLE "OrderNotification" ADD COLUMN "method" "NotificationMethod";
