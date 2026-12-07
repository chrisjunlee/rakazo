import { useLingui } from "@lingui/react/macro";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Progress,
  toast,
} from "@rakazo/ui-web";
import { useEffect, useState } from "react";
import type { createSpaceRpc } from "../../../../lib/query/rpc";
import type { BulkBotTarget, BulkFailure } from "../bulk-bot-actions";
import { runBulkBots } from "../bulk-bot-actions";
import type { BulkCompletionOptions } from "./bulk-dialog-shared";
import { BulkFailurePanel, botLabel, summarizeBotNames } from "./bulk-dialog-shared";

/** Confirmation dialog for destructive bulk actions (Archive or Delete). */
export function BulkConfirmDialog({
  kind,
  bots,
  rpc,
  onClose,
  onCompleted,
}: {
  kind: "archive" | "delete";
  bots: BulkBotTarget[];
  rpc: ReturnType<typeof createSpaceRpc>;
  onClose: () => void;
  onCompleted: (options?: BulkCompletionOptions) => Promise<void>;
}) {
  const { t } = useLingui();
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [failures, setFailures] = useState<BulkFailure[]>([]);
  const [remainingBots, setRemainingBots] = useState<BulkBotTarget[]>(bots);
  const busy = progress !== null;

  useEffect(() => {
    setFailures([]);
    setProgress(null);
    setRemainingBots(bots);
  }, [bots]);

  const execute = async (targets: BulkBotTarget[]) => {
    if (targets.length === 0) return;
    setFailures([]);
    setProgress({ done: 0, total: targets.length });
    const outcome = await runBulkBots(
      targets,
      (bot) =>
        kind === "delete"
          ? rpc.bots.remove(
              { botId: bot.id, deleteMemories: false },
              { context: { spaceId: bot.spaceId } },
            )
          : rpc.bots.archive({ botId: bot.id }, { context: { spaceId: bot.spaceId } }),
      (done, total) => setProgress({ done, total }),
      kind === "delete" ? t`Could not delete bot` : t`Could not archive bot`,
    );
    setProgress(null);
    await onCompleted({
      includeArchived: kind === "archive",
      clearSelection: outcome.failed.length === 0,
    });
    if (outcome.failed.length > 0) {
      setFailures(outcome.failed);
      setRemainingBots(outcome.failed.map((item) => item.bot));
      return;
    }
    const doneLabel = botLabel(outcome.succeeded.length);
    toast.success(kind === "delete" ? t`Deleted ${doneLabel}.` : t`Archived ${doneLabel}.`);
    onClose();
  };

  const titleLabel = botLabel(bots.length);
  const submitLabel = botLabel(remainingBots.length);
  const summary = summarizeBotNames(remainingBots);

  return (
    <Dialog open onOpenChange={(open) => (!open && !busy ? onClose() : undefined)}>
      <DialogContent className="max-w-md" data-testid={`bulk-${kind}-dialog`}>
        <DialogHeader>
          <DialogTitle>
            {kind === "delete" ? t`Delete ${titleLabel}?` : t`Archive ${titleLabel}?`}
          </DialogTitle>
          <DialogDescription>
            {kind === "delete"
              ? t`This permanently removes ${summary} and their conversations.`
              : t`This moves ${summary} to Archived. You can restore them later.`}
          </DialogDescription>
        </DialogHeader>

        {progress ? (
          <div className="space-y-1.5" data-testid="bulk-progress">
            <p className="text-label text-muted-foreground tabular-nums">
              {t`${progress.done} of ${progress.total}…`}
            </p>
            <Progress value={(progress.done / Math.max(progress.total, 1)) * 100} />
          </div>
        ) : null}

        <BulkFailurePanel
          failures={failures}
          busy={busy}
          onRetry={() => void execute(failures.map((item) => item.bot))}
        />

        <DialogFooter>
          <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
            {t`Cancel`}
          </Button>
          <Button
            type="button"
            variant={kind === "delete" ? "destructive" : "default"}
            disabled={busy || remainingBots.length === 0}
            data-testid={`bulk-${kind}-confirm`}
            onClick={() => void execute(remainingBots)}
          >
            {busy
              ? kind === "delete"
                ? t`Deleting…`
                : t`Archiving…`
              : kind === "delete"
                ? t`Delete ${submitLabel}`
                : t`Archive ${submitLabel}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
