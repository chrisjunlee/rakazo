import { useLingui } from "@lingui/react/macro";
import { Button } from "@rakazo/ui-web";
import { Notice } from "../../../../components/Notice";
import type { BulkBotTarget, BulkFailure } from "../bulk-bot-actions";

export type BulkCompletionOptions = {
  includeArchived?: boolean;
  clearSelection?: boolean;
};

export function botLabel(count: number): string {
  return count === 1 ? "1 bot" : `${count} bots`;
}

export function summarizeBotNames(bots: readonly BulkBotTarget[], limit = 4): string {
  const names = bots.map((bot) => bot.name);
  if (names.length <= limit) return names.join(", ");
  return `${names.slice(0, limit).join(", ")} +${names.length - limit} more`;
}

export function BulkFailurePanel({
  failures,
  busy,
  onRetry,
}: {
  failures: readonly BulkFailure[];
  busy: boolean;
  onRetry: () => void;
}) {
  const { t } = useLingui();
  if (failures.length === 0) return null;
  const label = botLabel(failures.length);
  return (
    <div
      data-testid="bulk-failure-notice"
      className="space-y-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-body-sm"
    >
      <Notice tone="error">{t`${label} failed:`}</Notice>
      <ul className="max-h-24 space-y-0.5 overflow-y-auto text-caption text-foreground">
        {failures.map(({ bot, reason }) => (
          <li key={bot.id} className="truncate">
            <span className="font-medium">{bot.name}:</span> {reason}
          </li>
        ))}
      </ul>
      <Button
        type="button"
        size="xs"
        variant="outline"
        disabled={busy}
        data-testid="bulk-retry-failed"
        onClick={onRetry}
      >
        {t`Retry failed`}
      </Button>
    </div>
  );
}
