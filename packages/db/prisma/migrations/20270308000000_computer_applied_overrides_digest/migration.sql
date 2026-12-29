-- Track applied per-bot resource overrides digest on computers for drift detection on boot.
ALTER TABLE "computers"
    ADD COLUMN "applied_overrides_digest" TEXT;
