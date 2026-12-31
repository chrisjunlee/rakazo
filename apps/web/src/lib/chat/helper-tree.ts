import type { FleetHelperStatus, SidebarHelperSummary } from "@rakazo/contracts";
import { formatCompactDuration } from "@rakazo/core";

/** Option A (locked): auto-collapse nested helper lists 10m after the latest helper finishes. */
export const HELPER_AUTO_COLLAPSE_MS = 10 * 60 * 1000;

const STATUS_PRIORITY: Record<FleetHelperStatus, number> = {
  blocked: 0,
  running: 1,
  failed: 2,
  done: 3,
  stopped: 4,
};

function parseTimestampMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

type HelperNode = Pick<SidebarHelperSummary, "status"> & {
  completedAt?: string | null;
  runId?: string;
  children?: readonly HelperNode[];
};

export function flattenHelpers<T extends { children?: readonly T[] }>(helpers: readonly T[]): T[] {
  const result: T[] = [];
  for (const helper of helpers) {
    result.push(helper);
    if (helper.children && helper.children.length > 0) {
      result.push(...flattenHelpers(helper.children));
    }
  }
  return result;
}

function isHelperActive(helper: Pick<SidebarHelperSummary, "status">): boolean {
  return helper.status === "running" || helper.status === "blocked";
}

export function hasBlockedHelper(helpers: readonly HelperNode[]): boolean {
  return helpers.some(
    (helper) =>
      helper.status === "blocked" ||
      (helper.children !== undefined && hasBlockedHelper(helper.children)),
  );
}

export function hasRunningHelper(helpers: readonly HelperNode[]): boolean {
  return helpers.some(
    (helper) =>
      helper.status === "running" ||
      (helper.children !== undefined && hasRunningHelper(helper.children)),
  );
}

function hasActiveHelper(helpers: readonly HelperNode[]): boolean {
  return helpers.some(
    (helper) =>
      isHelperActive(helper) || (helper.children !== undefined && hasActiveHelper(helper.children)),
  );
}

/** Latest finish timestamp (ms) across settled helpers and descendants, or null if none. */
function latestHelperFinishedAtMs(helpers: readonly HelperNode[]): number | null {
  let latest: number | null = null;
  for (const helper of flattenHelpers(helpers)) {
    if (isHelperActive(helper)) continue;
    const ms = parseTimestampMs(helper.completedAt);
    if (ms !== null && (latest === null || ms > latest)) latest = ms;
  }
  return latest;
}

/**
 * Default expansion under Option A (recursive across nested level-2 helpers):
 * - Expand whenever any helper or descendant is `running` or `blocked`.
 * - Otherwise remain expanded until 10 minutes after the latest helper/descendant finishes, then auto-collapse.
 */
export function isHelperGroupDefaultExpanded(
  helpers: readonly HelperNode[],
  nowMs: number,
): boolean {
  if (helpers.length === 0) return false;
  if (hasActiveHelper(helpers)) return true;
  const latestFinishedMs = latestHelperFinishedAtMs(helpers);
  if (latestFinishedMs === null) return false;
  return nowMs - latestFinishedMs < HELPER_AUTO_COLLAPSE_MS;
}

/**
 * Effective expansion state under Option A (recursive across nested level-2 helpers):
 * - `blocked` helpers or descendants are ALWAYS forced open; manual collapse cannot hide them.
 * - Otherwise honors manual toggle when set, falling back to default expansion rules.
 */
export function isHelperGroupExpanded(
  helpers: readonly HelperNode[],
  manualOverride: boolean | undefined,
  nowMs: number,
): boolean {
  if (helpers.length === 0) return false;
  if (hasBlockedHelper(helpers)) return true;
  if (manualOverride !== undefined) return manualOverride;
  return isHelperGroupDefaultExpanded(helpers, nowMs);
}

/**
 * Milliseconds until a settled helper group (including descendants) crosses the 10-minute auto-collapse boundary.
 * Returns null while active, when empty, when timestamps are missing, or once already expired.
 */
export function nextHelperAutoCollapseDelayMs(
  helpers: readonly HelperNode[],
  nowMs: number,
): number | null {
  if (helpers.length === 0 || hasActiveHelper(helpers)) return null;
  const latestFinishedMs = latestHelperFinishedAtMs(helpers);
  if (latestFinishedMs === null) return null;
  const remaining = latestFinishedMs + HELPER_AUTO_COLLAPSE_MS - nowMs;
  return remaining > 0 ? remaining : null;
}

export function helperActiveIdsKey(
  helpers: readonly (Pick<SidebarHelperSummary, "runId" | "status"> & {
    children?: readonly (Pick<SidebarHelperSummary, "runId" | "status"> & {
      children?: readonly Pick<SidebarHelperSummary, "runId" | "status">[];
    })[];
  })[],
): string {
  return flattenHelpers(helpers)
    .filter(isHelperActive)
    .map((helper) => helper.runId)
    .sort()
    .join(",");
}

export function sortSidebarHelpers(
  helpers: readonly SidebarHelperSummary[],
): SidebarHelperSummary[] {
  return [...helpers]
    .map((helper) =>
      helper.children && helper.children.length > 0
        ? { ...helper, children: sortSidebarHelpers(helper.children) }
        : helper,
    )
    .sort((a, b) => {
      const aBlocked = hasBlockedHelper([a]);
      const bBlocked = hasBlockedHelper([b]);
      if (aBlocked !== bBlocked) return aBlocked ? -1 : 1;
      const statusDiff = STATUS_PRIORITY[a.status] - STATUS_PRIORITY[b.status];
      if (statusDiff !== 0) return statusDiff;
      const aTime = parseTimestampMs(a.completedAt ?? a.startedAt) ?? 0;
      const bTime = parseTimestampMs(b.completedAt ?? b.startedAt) ?? 0;
      if (aTime !== bTime) return bTime - aTime;
      return a.name.localeCompare(b.name);
    });
}

function helperStatusLabel(status: FleetHelperStatus): string {
  switch (status) {
    case "blocked":
      return "Blocked";
    case "running":
      return "Running";
    case "done":
      return "Done";
    case "failed":
      return "Failed";
    case "stopped":
      return "Stopped";
  }
}

export function helperElapsedLabel(
  helper: Pick<SidebarHelperSummary, "status" | "startedAt" | "completedAt">,
  nowMs: number,
): string {
  if (helper.status === "blocked") return "Needs input";
  const startMs = parseTimestampMs(helper.startedAt);
  if (helper.status === "running") {
    if (startMs === null) return "Running";
    return formatCompactDuration(Math.max(0, nowMs - startMs)) ?? "0s";
  }
  const endMs = parseTimestampMs(helper.completedAt);
  if (startMs !== null && endMs !== null) {
    const duration = formatCompactDuration(Math.max(0, endMs - startMs));
    if (duration) return duration;
  }
  return helperStatusLabel(helper.status);
}

export function buildHelpersByBotId(
  overview:
    | { bots?: ReadonlyArray<{ botId: string; helpers?: readonly SidebarHelperSummary[] }> }
    | null
    | undefined,
): Map<string, SidebarHelperSummary[]> {
  const map = new Map<string, SidebarHelperSummary[]>();
  for (const bot of overview?.bots ?? []) {
    if (!bot.helpers || bot.helpers.length === 0) continue;
    map.set(bot.botId, sortSidebarHelpers(bot.helpers));
  }
  return map;
}
