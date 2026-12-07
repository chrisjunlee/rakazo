import type { Bot } from "@rakazo/contracts";
import { errorText } from "../../../lib/query/user-error";

export type BulkBotTarget = Pick<
  Bot,
  "id" | "spaceId" | "name" | "pinned" | "sectionId" | "unread" | "status"
> & {
  modelProvider?: string | null;
  modelId?: string | null;
  modelCredentialId?: string | null;
  computerAsleep?: boolean | null;
  computerState?: string | null;
};

export const BULK_CONFIRM_THRESHOLD = 5;
export const BULK_CONCURRENCY = 5;

export type BulkFailure = {
  bot: BulkBotTarget;
  reason: string;
};

export type BulkRunOutcome = {
  succeeded: BulkBotTarget[];
  failed: BulkFailure[];
};

/**
 * Executes an async action across bots with bounded concurrency so large fleets do not flood
 * the API at once, returning per-bot successes and failures for partial-retry handling.
 */
export async function runBulkBots(
  bots: readonly BulkBotTarget[],
  action: (bot: BulkBotTarget) => Promise<unknown>,
  onProgress?: (completed: number, total: number) => void,
  fallbackError = "Request failed",
): Promise<BulkRunOutcome> {
  const succeeded: BulkBotTarget[] = [];
  const failed: BulkFailure[] = [];
  const total = bots.length;
  let completed = 0;
  let cursor = 0;

  async function worker() {
    while (cursor < bots.length) {
      const index = cursor++;
      const bot = bots[index];
      if (!bot) continue;
      try {
        await action(bot);
        succeeded.push(bot);
      } catch (error) {
        failed.push({ bot, reason: errorText(error, fallbackError) });
      } finally {
        completed += 1;
        onProgress?.(completed, total);
      }
    }
  }

  const workers = Array.from({ length: Math.min(BULK_CONCURRENCY, Math.max(total, 1)) }, worker);
  await Promise.all(workers);
  return { succeeded, failed };
}
