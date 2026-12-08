-- Add per-computer WireGuard VPN profile, fail-closed kill switch, fallback preferences, and switch prompts.
ALTER TABLE "computers" ADD COLUMN "vpnProfile" TEXT;
ALTER TABLE "computers" ADD COLUMN "vpnLocked" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "computers" ADD COLUMN "vpnFallbackProfiles" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "computers" ADD COLUMN "vpnAutoFallback" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "vpn_switch_prompts" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "computerId" TEXT NOT NULL,
    "botId" TEXT,
    "failedProfile" TEXT NOT NULL,
    "suggestedProfile" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "failureReason" TEXT,
    "resolvedByUserId" TEXT,
    "resolvedProfile" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "vpn_switch_prompts_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "vpn_switch_prompts_spaceId_status_idx" ON "vpn_switch_prompts"("spaceId", "status");
CREATE INDEX "vpn_switch_prompts_computerId_status_idx" ON "vpn_switch_prompts"("computerId", "status");

ALTER TABLE "vpn_switch_prompts" ADD CONSTRAINT "vpn_switch_prompts_spaceId_fkey"
    FOREIGN KEY ("spaceId") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "vpn_switch_prompts" ADD CONSTRAINT "vpn_switch_prompts_computerId_fkey"
    FOREIGN KEY ("computerId") REFERENCES "computers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "vpn_switch_prompts" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "vpn_switch_prompts_tenant" ON "vpn_switch_prompts"
    USING ("spaceId" = current_setting('app.space_id', true));
CREATE POLICY "vpn_switch_prompts_system" ON "vpn_switch_prompts"
    USING ((SELECT app_rls_bypass()));
