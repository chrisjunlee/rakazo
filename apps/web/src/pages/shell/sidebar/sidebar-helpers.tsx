import { useLingui } from "@lingui/react/macro";
import { useNow, useTimeout } from "@rakazo/chat-ui/hooks";
import type { SidebarHelperSummary } from "@rakazo/contracts";
import { Spinner } from "@rakazo/ui-web";
import { ChevronDown, CircleAlert, GitBranch } from "lucide-react";
import type { ReactNode } from "react";
import { useState } from "react";
import {
  hasBlockedHelper,
  helperActiveIdsKey,
  helperElapsedLabel,
  isHelperGroupExpanded,
  nextHelperAutoCollapseDelayMs,
} from "../../../lib/chat/helper-tree";

function statusIndicator(status: SidebarHelperSummary["status"]) {
  switch (status) {
    case "blocked":
      return (
        <CircleAlert aria-hidden="true" className="size-3 shrink-0 text-warning" strokeWidth={2} />
      );
    case "running":
      return (
        <Spinner
          aria-hidden="true"
          className="size-2.5 shrink-0 text-status-working motion-reduce:animate-none"
        />
      );
    case "failed":
      return <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-destructive" />;
    case "done":
      return <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-success" />;
    case "stopped":
      return (
        <span
          aria-hidden="true"
          className="size-1.5 shrink-0 rounded-full bg-muted-foreground/50"
        />
      );
  }
}

export function SidebarHelpers({
  botId,
  helpers,
  compact = false,
  onOpenHelper,
}: {
  botId: string;
  helpers: readonly SidebarHelperSummary[];
  compact?: boolean;
  onOpenHelper: (helper: SidebarHelperSummary) => void;
}) {
  const { t } = useLingui();
  const [settledNowMs, setSettledNowMs] = useState(() => Date.now());
  const [manualState, setManualState] = useState<{
    expanded: boolean;
    activeIdsKey: string;
  } | null>(null);

  const activeIdsKey = helperActiveIdsKey(helpers);
  const blocked = hasBlockedHelper(helpers);
  const hasRunning = helpers.some((helper) => helper.status === "running");
  const liveNowMs = useNow(hasRunning ? 1_000 : null);
  const nowMs = hasRunning ? liveNowMs : settledNowMs;
  const collapseDelay = nextHelperAutoCollapseDelayMs(helpers, nowMs);
  const restartKey =
    collapseDelay === null
      ? null
      : `${botId}:${helpers.map((h) => `${h.runId}:${h.completedAt ?? ""}`).join(",")}`;

  useTimeout(
    () => setSettledNowMs(Date.now()),
    collapseDelay === null ? null : Math.min(collapseDelay + 25, 2_147_483_647),
    restartKey,
  );

  if (helpers.length === 0) return null;

  const manualOverride =
    manualState && manualState.activeIdsKey === activeIdsKey ? manualState.expanded : undefined;
  const expanded = isHelperGroupExpanded(helpers, manualOverride, nowMs);
  const runningCount = helpers.filter((helper) => helper.status === "running").length;
  const blockedCount = helpers.filter((helper) => helper.status === "blocked").length;

  const summary =
    blockedCount > 0
      ? t`${blockedCount} needs input`
      : runningCount > 0
        ? t`${runningCount} running`
        : helpers.length === 1
          ? t`1 helper`
          : t`${helpers.length} helpers`;

  const indentClass = compact ? "ps-9 pe-2" : "ps-12 pe-2.5";

  return (
    <div
      data-sidebar-helpers={botId}
      data-sidebar-helpers-expanded={expanded ? "true" : "false"}
      data-sidebar-helpers-blocked={blocked ? "true" : undefined}
      className="flex flex-col gap-0.5 pb-1"
    >
      <button
        type="button"
        data-sidebar-helpers-toggle={botId}
        aria-expanded={expanded}
        aria-disabled={blocked ? "true" : undefined}
        title={blocked ? t`Blocked helpers stay visible until resolved` : undefined}
        onClick={() => {
          if (blocked) return;
          setManualState({ expanded: !expanded, activeIdsKey });
        }}
        className={`flex min-h-6 w-full items-center gap-1.5 rounded-md ${indentClass} py-0.5 text-start text-caption text-muted-foreground transition-colors ${
          blocked
            ? "cursor-default"
            : "cursor-pointer hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
        } focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring`}
      >
        <GitBranch aria-hidden="true" className="size-3 shrink-0" strokeWidth={1.75} />
        <span className="truncate font-medium tabular-nums">{summary}</span>
        {blocked ? null : (
          <ChevronDown
            aria-hidden="true"
            size={12}
            strokeWidth={1.8}
            className={`ms-auto shrink-0 motion-safe:transition-transform ${
              expanded ? "" : "-rotate-90 rtl:rotate-90"
            }`}
          />
        )}
      </button>
      {expanded ? (
        <div data-sidebar-helpers-list={botId} className="flex flex-col gap-0.5">
          {helpers.map((helper) => {
            const elapsed = helperElapsedLabel(helper, nowMs);
            return (
              <button
                key={helper.runId}
                type="button"
                data-sidebar-helper-id={helper.runId}
                data-sidebar-helper-status={helper.status}
                onClick={() => onOpenHelper(helper)}
                className={`flex min-h-7 w-full items-center gap-1.5 rounded-lg ${indentClass} py-1 text-start transition-colors hover:bg-sidebar-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring`}
              >
                {statusIndicator(helper.status)}
                <span
                  dir="auto"
                  className={`min-w-0 flex-1 truncate text-label ${
                    helper.status === "blocked" || helper.unseen
                      ? "font-semibold text-foreground"
                      : "font-medium text-foreground/85"
                  }`}
                >
                  {helper.name}
                </span>
                <span
                  className={`shrink-0 text-caption tabular-nums ${
                    helper.status === "blocked"
                      ? "font-medium text-warning"
                      : helper.status === "running"
                        ? "text-status-working"
                        : "text-muted-foreground"
                  }`}
                >
                  {elapsed}
                </span>
                {helper.unseen ? (
                  <span
                    aria-hidden="true"
                    data-sidebar-helper-unseen
                    className="size-1.5 shrink-0 rounded-full bg-unread"
                  />
                ) : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

/** Keeps the bot row's relative overlay context intact while nesting its helpers underneath. */
export function SidebarRowWithHelpers({
  botId,
  helpers,
  compact,
  onOpenHelper,
  children,
}: {
  botId: string;
  helpers: readonly SidebarHelperSummary[] | undefined;
  compact: boolean;
  onOpenHelper?: (helper: SidebarHelperSummary) => void;
  children: ReactNode;
}) {
  if (!onOpenHelper || !helpers || helpers.length === 0) return children;
  return (
    <div className="flex flex-col">
      {children}
      <SidebarHelpers
        botId={botId}
        helpers={helpers}
        compact={compact}
        onOpenHelper={onOpenHelper}
      />
    </div>
  );
}
