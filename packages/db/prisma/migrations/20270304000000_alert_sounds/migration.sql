-- Account-level alert sounds. Mute defaults off. Cue overrides default to an empty map.
ALTER TABLE "user" ADD COLUMN "soundsMuted" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "user" ADD COLUMN "soundCues" JSONB NOT NULL DEFAULT '{}';
