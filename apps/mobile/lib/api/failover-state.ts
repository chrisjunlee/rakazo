import { useEffect, useSyncExternalStore } from "react";

export type FailoverCandidate = {
  apiBase: string;
  host: string;
  headers: Record<string, string>;
  isPrimaryReturn: boolean;
};

export type FailoverSwitchResult =
  | { ok: true; url: string }
  | { ok: false; cancelled: true }
  | { ok: false; cancelled?: false; error: string };

type FailoverDriver = {
  probe: () => Promise<FailoverCandidate | null>;
  switchTo: (candidate: FailoverCandidate) => Promise<FailoverSwitchResult>;
};

type FailoverSnapshot = {
  reachable: boolean;
  candidate: FailoverCandidate | null;
  probing: boolean;
  switching: boolean;
  dismissed: boolean;
  inlineCount: number;
};

const EMPTY_SNAPSHOT: FailoverSnapshot = {
  reachable: true,
  candidate: null,
  probing: false,
  switching: false,
  dismissed: false,
  inlineCount: 0,
};

let snapshot: FailoverSnapshot = EMPTY_SNAPSHOT;
let driver: FailoverDriver | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of [...listeners]) listener();
}

function updateSnapshot(patch: Partial<FailoverSnapshot>): void {
  const next: FailoverSnapshot = { ...snapshot, ...patch };
  if (
    next.reachable === snapshot.reachable &&
    next.candidate === snapshot.candidate &&
    next.probing === snapshot.probing &&
    next.switching === snapshot.switching &&
    next.dismissed === snapshot.dismissed &&
    next.inlineCount === snapshot.inlineCount
  ) {
    return;
  }
  snapshot = next;
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Reactive store updated by `lib/api/failover.ts` so UI components carry zero native imports. */
export const failoverStateStore = {
  registerDriver(nextDriver: FailoverDriver): void {
    driver = nextDriver;
  },
  setReachable(reachable: boolean): void {
    updateSnapshot({ reachable });
  },
  setCandidate(candidate: FailoverCandidate | null): void {
    updateSnapshot({ candidate, probing: false });
  },
  setProbing(probing: boolean): void {
    updateSnapshot({ probing });
  },
  setSwitching(switching: boolean): void {
    updateSnapshot({ switching });
  },
  resetEpisode(): void {
    updateSnapshot({ candidate: null, probing: false, dismissed: false });
  },
  getSnapshot(): FailoverSnapshot {
    return snapshot;
  },
};

/** Pure visibility guard for the global failover banner. */
export function shouldShowFailoverBanner(state: {
  reachable: boolean;
  hasCandidate: boolean;
  dismissed: boolean;
  inlineActive: boolean;
  pathname: string;
}): boolean {
  return (
    !state.reachable &&
    state.hasCandidate &&
    !state.dismissed &&
    !state.inlineActive &&
    state.pathname !== "/server"
  );
}

function dismissFailoverBanner(): void {
  updateSnapshot({ dismissed: true });
}

function setInlineActive(delta: 1 | -1): void {
  updateSnapshot({ inlineCount: Math.max(0, snapshot.inlineCount + delta) });
}

/** Subscribes a screen or inline offline control to failover candidate state and actions. */
export function useFailoverState(options?: { inline?: boolean; enabled?: boolean }) {
  const inline = options?.inline ?? false;
  const enabled = options?.enabled ?? true;
  const state = useSyncExternalStore(
    subscribe,
    failoverStateStore.getSnapshot,
    failoverStateStore.getSnapshot,
  );
  const hasCandidate = state.candidate !== null;

  useEffect(() => {
    if (enabled && driver && !state.reachable && !hasCandidate && !state.probing) {
      void driver.probe();
    }
  }, [enabled, state.reachable, hasCandidate, state.probing]);

  useEffect(() => {
    if (!inline || !enabled || state.reachable || !hasCandidate) return;
    setInlineActive(1);
    return () => {
      setInlineActive(-1);
    };
  }, [inline, enabled, state.reachable, hasCandidate]);

  const switchToFailover = async (): Promise<FailoverSwitchResult> => {
    if (!driver || !state.candidate) {
      return { ok: false, error: "No failover server available" };
    }
    return driver.switchTo(state.candidate);
  };

  return {
    reachable: state.reachable,
    candidate: state.candidate,
    probing: state.probing,
    switching: state.switching,
    dismissed: state.dismissed,
    inlineActive: state.inlineCount > 0,
    isPrimaryReturn: state.candidate?.isPrimaryReturn ?? false,
    switchToFailover,
    dismiss: dismissFailoverBanner,
    recheck: () => {
      if (driver) void driver.probe();
    },
  };
}
