-- Wall clock the bot's run worked, so clients can caption a finished reply.
ALTER TABLE "messages" ADD COLUMN "durationMs" INTEGER;
