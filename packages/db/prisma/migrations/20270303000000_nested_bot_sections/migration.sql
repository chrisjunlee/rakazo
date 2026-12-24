-- Add recursive parentId hierarchy to bot_sections
ALTER TABLE "bot_sections" ADD COLUMN "parentId" TEXT;

-- Drop space+user+name uniqueness so sibling subsections under different parents can share names
DROP INDEX IF EXISTS "bot_sections_spaceId_userId_name_key";

-- Index parent lookups within a space
CREATE INDEX "bot_sections_spaceId_parentId_idx" ON "bot_sections"("spaceId", "parentId");

-- Foreign key for parent section (SetNull on delete as fallback; repository promotes children explicitly)
ALTER TABLE "bot_sections"
  ADD CONSTRAINT "bot_sections_parentId_fkey"
  FOREIGN KEY ("parentId") REFERENCES "bot_sections"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
