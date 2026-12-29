-- Timestamp of the most recent user edit to a sent message.
ALTER TABLE "messages" ADD COLUMN "editedAt" TIMESTAMP(3);
