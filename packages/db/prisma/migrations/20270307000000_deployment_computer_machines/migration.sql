-- Deployment computer machine pool and per-bot machine routing/overrides.
CREATE TABLE "deployment_computer_machines" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "providerKind" TEXT NOT NULL,
    "hostAddress" TEXT,
    "defaults" JSONB,
    "config_cipher" TEXT NOT NULL,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "deployment_computer_machines_pkey" PRIMARY KEY ("id")
);

-- Enforce case-insensitive unique machine names across the deployment pool.
CREATE UNIQUE INDEX "deployment_computer_machines_name_lower_idx"
    ON "deployment_computer_machines" (LOWER("name"));

-- Enforce at most one UI machine marked as the deployment default.
CREATE UNIQUE INDEX "deployment_computer_machines_single_default_idx"
    ON "deployment_computer_machines" ("isDefault")
    WHERE "isDefault" = true;

ALTER TABLE "bots"
    ADD COLUMN "computer_machine_id" TEXT,
    ADD COLUMN "computer_overrides" JSONB;

CREATE INDEX "bots_computer_machine_id_idx"
    ON "bots" ("computer_machine_id");

ALTER TABLE "computers"
    ADD COLUMN "machine_id" TEXT;

CREATE INDEX "computers_machine_id_idx"
    ON "computers" ("machine_id");
