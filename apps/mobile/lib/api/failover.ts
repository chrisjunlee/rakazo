import { t } from "@lingui/core/macro";
import { confirmUnsentSendLoss } from "../thread/send/unsent-send-warning";
import {
  currentApiBase,
  isServerReachable,
  noteServerReachable,
  subscribeApiBase,
  subscribeServerReachable,
} from "./api";
import { saveApiBase } from "./api-server";
import { defaultApiBase, displaySavedServer, fallbackApiBases, probeApiBase } from "./endpoint";
import type { FailoverCandidate, FailoverSwitchResult } from "./failover-state";
import { failoverStateStore } from "./failover-state";
import { savedServers } from "./saved-servers";
import { serverHeaders } from "./server-headers";

let subscriptionsReady = false;
let probeEpoch = 0;
let inFlightProbe: {
  epoch: number;
  apiBase: string;
  promise: Promise<FailoverCandidate | null>;
} | null = null;
let lastKnownApiBase: string | undefined;
let lastKnownReachable: boolean | undefined;

function resetEpisode(): void {
  probeEpoch += 1;
  inFlightProbe = null;
  failoverStateStore.resetEpisode();
}

function safeCurrentApiBase(): string {
  try {
    return currentApiBase();
  } catch {
    return defaultApiBase();
  }
}

function toCandidate(apiBase: string, headers: Record<string, string>): FailoverCandidate {
  return {
    apiBase,
    host: displaySavedServer(apiBase),
    headers,
    isPrimaryReturn: apiBase === defaultApiBase(),
  };
}

function ensureSubscriptions(): void {
  if (subscriptionsReady) return;
  subscriptionsReady = true;
  lastKnownApiBase = safeCurrentApiBase();
  lastKnownReachable = isServerReachable();
  failoverStateStore.setReachable(lastKnownReachable);
  failoverStateStore.registerDriver({
    probe: () => probeFailoverServer(),
    switchTo: (candidate) => switchToFailoverServer(candidate),
  });

  subscribeServerReachable(() => {
    const reachable = isServerReachable();
    if (reachable === lastKnownReachable) return;
    lastKnownReachable = reachable;
    failoverStateStore.setReachable(reachable);
    if (reachable) {
      resetEpisode();
    } else {
      void probeFailoverServer();
    }
  });

  subscribeApiBase(() => {
    const nextBase = safeCurrentApiBase();
    if (nextBase === lastKnownApiBase) return;
    lastKnownApiBase = nextBase;
    resetEpisode();
  });
}

/** Wires reachability monitoring and the failover probe/switch driver once at app startup. */
export function installFailoverMonitor(): void {
  ensureSubscriptions();
}

/**
 * Returns healthy-check candidates for the current server: configured fallback URLs when on the
 * primary server, or the primary server itself when currently on a configured fallback.
 */
export function failoverCandidates(current = safeCurrentApiBase()): FailoverCandidate[] {
  const fallbacks = fallbackApiBases();
  if (fallbacks.length === 0) return [];
  const primary = defaultApiBase();
  const savedByUrl = new Map(savedServers().map((entry) => [entry.apiBase, entry]));

  if (current === primary) {
    return fallbacks
      .filter((url) => url !== current)
      .map((apiBase) => {
        const stored = savedByUrl.get(apiBase);
        return toCandidate(apiBase, stored?.headers ?? {});
      });
  }

  if (fallbacks.includes(current)) {
    return [toCandidate(primary, serverHeaders(primary))];
  }

  return [];
}

/** Probes failover candidates sequentially via `/rpc/health`, deduplicating concurrent calls. */
export function probeFailoverServer(
  fetchImpl: typeof fetch = fetch,
): Promise<FailoverCandidate | null> {
  ensureSubscriptions();
  if (isServerReachable()) return Promise.resolve(null);

  const activeBase = safeCurrentApiBase();
  if (inFlightProbe && inFlightProbe.epoch === probeEpoch && inFlightProbe.apiBase === activeBase) {
    return inFlightProbe.promise;
  }

  const candidates = failoverCandidates(activeBase);
  if (candidates.length === 0) {
    failoverStateStore.setCandidate(null);
    return Promise.resolve(null);
  }

  const epoch = probeEpoch;
  failoverStateStore.setProbing(true);

  const promise = (async (): Promise<FailoverCandidate | null> => {
    try {
      for (const item of candidates) {
        const probed = await probeApiBase(item.apiBase, fetchImpl, item.headers);
        if (epoch !== probeEpoch || isServerReachable() || safeCurrentApiBase() !== activeBase) {
          return null;
        }
        if (probed.ok) {
          const healthy = toCandidate(probed.url, item.headers);
          failoverStateStore.setCandidate(healthy);
          return healthy;
        }
      }
      if (epoch === probeEpoch) {
        failoverStateStore.setCandidate(null);
      }
      return null;
    } finally {
      if (inFlightProbe?.epoch === epoch) {
        inFlightProbe = null;
      }
    }
  })();

  inFlightProbe = { epoch, apiBase: activeBase, promise };
  return promise;
}

/** Confirms any unsent send loss, switches to `candidate`, and marks the new server reachable. */
export async function switchToFailoverServer(
  candidate: Pick<FailoverCandidate, "apiBase" | "headers">,
): Promise<FailoverSwitchResult> {
  ensureSubscriptions();
  if (failoverStateStore.getSnapshot().switching) {
    return { ok: false, error: t`Switch already in progress` };
  }
  failoverStateStore.setSwitching(true);
  try {
    if (!(await confirmUnsentSendLoss("server-switch"))) {
      return { ok: false, cancelled: true };
    }
    const saved = await saveApiBase(candidate.apiBase, candidate.headers);
    if (!saved.ok) {
      return { ok: false, error: saved.error };
    }
    resetEpisode();
    noteServerReachable(true);
    return { ok: true, url: saved.url };
  } finally {
    failoverStateStore.setSwitching(false);
  }
}
