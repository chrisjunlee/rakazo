-- Personal app connections can be account/box-scoped (spaceId IS NULL, userId IS NOT NULL)
-- alongside legacy Space-scoped personal connections and organization connections.
ALTER TABLE "connections" DROP CONSTRAINT "connections_owner_check";
ALTER TABLE "connections" ADD CONSTRAINT "connections_owner_check" CHECK (
  ("organizationId" IS NULL AND "userId" IS NOT NULL)
  OR ("organizationId" IS NOT NULL AND "userId" IS NULL AND "spaceId" IS NULL)
);

CREATE INDEX "connections_userId_account_idx"
  ON "connections" ("userId", "connectorId")
  WHERE "spaceId" IS NULL AND "organizationId" IS NULL;

CREATE POLICY connections_account ON "connections"
  USING (
    "organizationId" IS NULL
    AND "spaceId" IS NULL
    AND "userId" = NULLIF(current_setting('app.user_id', true), '')
  );
