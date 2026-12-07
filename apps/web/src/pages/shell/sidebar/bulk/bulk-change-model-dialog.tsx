import { useLingui } from "@lingui/react/macro";
import { useListSearch } from "@rakazo/chat-ui/hooks";
import type { ThinkingLevel } from "@rakazo/contracts";
import type { ChatModelChoice } from "@rakazo/core";
import {
  botModelKey,
  botModelPick,
  botModelState,
  collapseOlderModels,
  groupModelChoices,
  modelChoiceSearchText,
  modelMark,
} from "@rakazo/core";
import { localizeModelEntry } from "@rakazo/i18n/model-provider";
import { thinkingLevelLabel } from "@rakazo/i18n/thinking-level";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  ListSearchInput,
  Progress,
  Toggle,
  toast,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { ModelMarkIcon } from "../../../../components/models/ModelMarkIcon";
import { TextOnlyMark } from "../../../../components/models/TextOnlyMark";
import { Notice } from "../../../../components/Notice";
import { useSpaceQueries } from "../../../../lib/query/query";
import type { createSpaceRpc } from "../../../../lib/query/rpc";
import type { BulkBotTarget, BulkFailure } from "../bulk-bot-actions";
import { runBulkBots } from "../bulk-bot-actions";
import type { BulkCompletionOptions } from "./bulk-dialog-shared";
import { BulkFailurePanel, botLabel, summarizeBotNames } from "./bulk-dialog-shared";

const ALL_THINKING_LEVELS: readonly ThinkingLevel[] = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
];

function sectionMark(models: readonly ChatModelChoice[]) {
  const first = models[0] ? modelMark(models[0]) : undefined;
  return first && models.every((model) => modelMark(model) === first) ? first : undefined;
}

/** Bulk Change Model dialog: change model + effort, reset to default model, or change effort only. */
export function BulkChangeModelDialog({
  bots,
  activeSpaceId,
  rpc,
  onClose,
  onCompleted,
}: {
  bots: BulkBotTarget[];
  activeSpaceId?: string;
  rpc: ReturnType<typeof createSpaceRpc>;
  onClose: () => void;
  onCompleted: (options?: BulkCompletionOptions) => Promise<void>;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const credentialsQuery = useQuery(queries.models.credentials.queryOptions());
  const catalogQuery = useQuery(queries.models.list.queryOptions());
  const meQuery = useQuery(queries.me.queryOptions());
  const loading = Boolean(
    credentialsQuery.isPending || catalogQuery.isPending || meQuery.isPending,
  );
  const credentials = credentialsQuery.data ?? [];
  const rawCatalog = catalogQuery.data ?? [];
  const catalog = useMemo(() => rawCatalog.map(localizeModelEntry), [rawCatalog]);
  const me = meQuery.data ?? null;

  const [mode, setMode] = useState<"model" | "effort">("model");
  const [modelKey, setModelKey] = useState("");
  const [effort, setEffort] = useState<string>("");
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [failures, setFailures] = useState<BulkFailure[]>([]);
  const [remainingBots, setRemainingBots] = useState<BulkBotTarget[]>(bots);
  const [skippedNote, setSkippedNote] = useState<string | null>(null);

  useEffect(() => {
    setFailures([]);
    setProgress(null);
    setSkippedNote(null);
    setRemainingBots(bots);
  }, [bots]);

  const modelState = useMemo(
    () =>
      botModelState({
        credentials,
        catalog,
        me,
        modelKey,
      }),
    [credentials, catalog, me, modelKey],
  );

  const { query, setQuery, showSearch, visible } = useListSearch(modelState.choices, {
    text: modelChoiceSearchText,
  });
  const sections = useMemo(
    () => collapseOlderModels(groupModelChoices(visible, ""), modelState.shownKey, expanded),
    [visible, modelState.shownKey, expanded],
  );

  const busy = progress !== null;
  const availableEfforts = mode === "model" ? modelState.thinkingLevels : ALL_THINKING_LEVELS;
  const spansMultipleSpaces = useMemo(() => {
    if (activeSpaceId && bots.some((bot) => bot.spaceId !== activeSpaceId)) return true;
    return new Set(bots.map((bot) => bot.spaceId)).size > 1;
  }, [activeSpaceId, bots]);

  const execute = async (targets: BulkBotTarget[]) => {
    if (loading || targets.length === 0) return;
    setFailures([]);
    setSkippedNote(null);
    let runnable = targets;
    let skipped = 0;
    const effortByBotId = new Map<string, ThinkingLevel | null>();

    if (mode === "effort") {
      if (effort === "") {
        for (const bot of targets) effortByBotId.set(bot.id, null);
      } else {
        const chosenLevel = effort as ThinkingLevel;
        const supported: BulkBotTarget[] = [];
        for (const bot of targets) {
          const state = botModelState({
            credentials,
            catalog,
            me,
            modelKey: botModelKey(bot),
          });
          if (state.thinkingLevels.includes(chosenLevel)) {
            supported.push(bot);
            effortByBotId.set(bot.id, state.savedThinkingLevel(chosenLevel));
          } else {
            skipped += 1;
          }
        }
        runnable = supported;
        if (runnable.length === 0) {
          const effortName = thinkingLevelLabel(chosenLevel);
          setSkippedNote(
            t`None of the selected bots support ${effortName} effort on their current model.`,
          );
          return;
        }
      }
    }

    setProgress({ done: 0, total: runnable.length });
    const outcome = await runBulkBots(
      runnable,
      async (bot) => {
        if (mode === "model") {
          const pick = botModelPick(modelKey);
          const thinkingLevel =
            effort && modelState.thinkingLevels.includes(effort as ThinkingLevel)
              ? modelState.savedThinkingLevel(effort as ThinkingLevel)
              : null;
          await rpc.bots.update(
            { botId: bot.id, ...pick, thinkingLevel },
            { context: { spaceId: bot.spaceId } },
          );
          return;
        }
        const thinkingLevel = effortByBotId.get(bot.id) ?? null;
        await rpc.bots.update(
          { botId: bot.id, thinkingLevel },
          { context: { spaceId: bot.spaceId } },
        );
      },
      (done, total) => setProgress({ done, total }),
      t`Could not update model`,
    );
    setProgress(null);
    await onCompleted({ includeArchived: false, clearSelection: outcome.failed.length === 0 });

    if (outcome.failed.length > 0) {
      setFailures(outcome.failed);
      setRemainingBots(outcome.failed.map((item) => item.bot));
      if (skipped > 0) {
        const skippedLabel = botLabel(skipped);
        setSkippedNote(
          t`${skippedLabel} skipped because their current model does not support that effort level.`,
        );
      }
      return;
    }

    const updatedLabel = botLabel(outcome.succeeded.length);
    toast.success(
      skipped > 0
        ? t`Updated ${updatedLabel}; skipped ${skipped} without that effort level.`
        : t`Updated ${updatedLabel}.`,
    );
    onClose();
  };

  const titleLabel = botLabel(bots.length);
  const submitLabel = botLabel(remainingBots.length);

  return (
    <Dialog open onOpenChange={(open) => (!open && !busy ? onClose() : undefined)}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl"
        data-testid="bulk-change-model-dialog"
      >
        <DialogHeader>
          <DialogTitle>{t`Change model for ${titleLabel}`}</DialogTitle>
          <DialogDescription>{summarizeBotNames(bots)}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {spansMultipleSpaces ? (
            <Notice tone="warning">
              {t`Selected bots span multiple Spaces. Model credentials and Space defaults are evaluated from your active Space.`}
            </Notice>
          ) : null}

          <div className="grid grid-cols-2 gap-2">
            <Toggle
              variant="outline"
              pressed={mode === "model"}
              disabled={busy || loading}
              onPressedChange={(pressed) => {
                if (pressed) {
                  setMode("model");
                  setEffort("");
                  setSkippedNote(null);
                }
              }}
            >
              {t`Model & effort`}
            </Toggle>
            <Toggle
              variant="outline"
              pressed={mode === "effort"}
              disabled={busy || loading}
              onPressedChange={(pressed) => {
                if (pressed) {
                  setMode("effort");
                  setEffort("");
                  setSkippedNote(null);
                }
              }}
            >
              {t`Effort only`}
            </Toggle>
          </div>

          {loading ? (
            <p className="py-4 text-center text-body-sm text-muted-foreground">
              {t`Loading available models…`}
            </p>
          ) : mode === "model" ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-label font-medium text-muted-foreground">{t`Model`}</span>
                {modelState.selectedName ? (
                  <span className="truncate text-caption text-foreground">
                    {t`Selected:`} <span className="font-medium">{modelState.selectedName}</span>
                  </span>
                ) : null}
              </div>
              {showSearch ? (
                <ListSearchInput
                  query={query}
                  setQuery={setQuery}
                  label={t`Search models`}
                  placeholder={t`Search models…`}
                />
              ) : null}
              <div
                role="listbox"
                aria-label={t`Choose a model`}
                data-testid="bulk-model-list"
                className="rk-scroll max-h-64 space-y-2 overflow-y-auto rounded-xl border border-border bg-muted/20 p-1.5"
              >
                {sections.length === 0 ? (
                  <p className="px-3 py-6 text-center text-body-sm text-muted-foreground">
                    {t`No matching models`}
                  </p>
                ) : (
                  sections.map((section) => {
                    const mark = sectionMark(section.data);
                    return (
                      <div key={section.key} className="space-y-0.5">
                        {section.heading ? (
                          <div className="flex items-center gap-1.5 px-2.5 pt-1.5 pb-1 text-caption font-medium text-muted-foreground">
                            {mark ? <ModelMarkIcon mark={mark} className="size-3.5" /> : null}
                            <span>{section.heading}</span>
                          </div>
                        ) : null}
                        {section.data.map((choice) => {
                          const isSelected = choice.key === modelState.shownKey;
                          return (
                            <button
                              key={choice.key}
                              type="button"
                              role="option"
                              aria-selected={isSelected}
                              disabled={busy}
                              data-testid={`bulk-model-option-${choice.key || "default"}`}
                              onClick={() => {
                                setModelKey(modelState.savedModelKey(choice.key));
                                setEffort("");
                              }}
                              className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-start text-body-sm transition-colors ${
                                isSelected
                                  ? "bg-primary/14 font-medium text-foreground ring-1 ring-inset ring-primary/60"
                                  : "text-foreground hover:bg-accent"
                              } disabled:opacity-50`}
                            >
                              <ModelMarkIcon
                                mark={modelMark(choice)}
                                className="size-4 shrink-0 text-muted-foreground"
                              />
                              <span className="min-w-0 flex-1 truncate">
                                {choice.title ?? choice.label}
                              </span>
                              {choice.detail ? (
                                <span className="shrink-0 text-caption text-muted-foreground">
                                  {choice.detail}
                                </span>
                              ) : null}
                              {choice.images === false ? (
                                <span className="shrink-0 text-muted-foreground">
                                  <TextOnlyMark />
                                </span>
                              ) : null}
                              {isSelected ? (
                                <Check
                                  className="size-4 shrink-0 text-primary"
                                  aria-hidden="true"
                                />
                              ) : null}
                            </button>
                          );
                        })}
                        {section.collapsed ? (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => setExpanded((prev) => new Set(prev).add(section.key))}
                            className="w-full rounded-lg px-2.5 py-1.5 text-start text-caption text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                          >
                            {t`Show more`}
                          </button>
                        ) : null}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          ) : (
            <p className="text-body-sm text-muted-foreground">
              {t`Keeps each bot's current model and updates its effort level where supported.`}
            </p>
          )}

          {!loading && availableEfforts.length > 0 ? (
            <div className="space-y-2">
              <span className="text-label font-medium text-muted-foreground">{t`Effort level`}</span>
              <div data-testid="bulk-effort-options" className="flex flex-wrap gap-1.5">
                {[
                  { value: "", label: t`Model default` },
                  ...availableEfforts.map((level) => ({
                    value: level,
                    label: thinkingLevelLabel(level),
                  })),
                ].map((option) => {
                  const active = effort === option.value;
                  return (
                    <button
                      key={option.value || "default"}
                      type="button"
                      aria-pressed={active}
                      disabled={busy}
                      data-testid={`bulk-effort-option-${option.value || "default"}`}
                      onClick={() => setEffort(option.value)}
                      className={`rounded-lg border px-2.5 py-1.5 text-caption font-medium transition-colors ${
                        active
                          ? "border-primary bg-primary/14 text-foreground"
                          : "border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground"
                      } disabled:opacity-50`}
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          {skippedNote ? <Notice tone="warning">{skippedNote}</Notice> : null}

          {progress ? (
            <div className="space-y-1.5" data-testid="bulk-progress">
              <p className="text-label text-muted-foreground tabular-nums">
                {t`Updating ${progress.done} of ${progress.total}…`}
              </p>
              <Progress value={(progress.done / Math.max(progress.total, 1)) * 100} />
            </div>
          ) : null}

          <BulkFailurePanel
            failures={failures}
            busy={busy}
            onRetry={() => void execute(failures.map((item) => item.bot))}
          />
        </div>

        <DialogFooter>
          <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
            {t`Cancel`}
          </Button>
          <Button
            type="button"
            disabled={busy || loading || remainingBots.length === 0}
            data-testid="bulk-change-model-submit"
            onClick={() => void execute(remainingBots)}
          >
            {busy ? t`Applying…` : t`Apply to ${submitLabel}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
