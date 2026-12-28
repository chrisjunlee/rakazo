import { deferred } from "@rakazo/core/test-async";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  apiBase: "https://primary.example.com",
  reachable: true,
  reachableListeners: new Set<() => void>(),
  apiBaseListeners: new Set<() => void>(),
  fallbacks: [] as string[],
  saved: [] as Array<{ apiBase: string; headers: Record<string, string> }>,
  primaryHeaders: {} as Record<string, string>,
  probeApiBase: vi.fn(),
  saveApiBase: vi.fn(),
  confirmUnsentSendLoss: vi.fn(),
  noteServerReachable: vi.fn(),
}));

vi.mock("../../lib/thread/send/unsent-send-warning", () => ({
  confirmUnsentSendLoss: (...args: unknown[]) => state.confirmUnsentSendLoss(...args),
}));

vi.mock("./api", () => ({
  currentApiBase: () => state.apiBase,
  isServerReachable: () => state.reachable,
  noteServerReachable: (reachable: boolean) => {
    state.noteServerReachable(reachable);
    state.reachable = reachable;
    for (const listener of [...state.reachableListeners]) listener();
  },
  subscribeServerReachable: (listener: () => void) => {
    state.reachableListeners.add(listener);
    return () => {
      state.reachableListeners.delete(listener);
    };
  },
  subscribeApiBase: (listener: () => void) => {
    state.apiBaseListeners.add(listener);
    return () => {
      state.apiBaseListeners.delete(listener);
    };
  },
}));

vi.mock("./api-server", () => ({
  saveApiBase: (...args: unknown[]) => state.saveApiBase(...args),
}));

vi.mock("./endpoint", () => ({
  defaultApiBase: () => "https://primary.example.com",
  displaySavedServer: (url: string) => new URL(url).host,
  fallbackApiBases: () => state.fallbacks,
  probeApiBase: (...args: unknown[]) => state.probeApiBase(...args),
}));

vi.mock("./saved-servers", () => ({
  savedServers: () => state.saved,
}));

vi.mock("./server-headers", () => ({
  serverHeaders: () => state.primaryHeaders,
}));

import { failoverCandidates, probeFailoverServer, switchToFailoverServer } from "./failover";
import { failoverStateStore, shouldShowFailoverBanner } from "./failover-state";

function setReachable(next: boolean) {
  state.reachable = next;
  for (const listener of [...state.reachableListeners]) listener();
}

function setApiBase(next: string) {
  state.apiBase = next;
  for (const listener of [...state.apiBaseListeners]) listener();
}

beforeEach(() => {
  state.apiBase = "https://primary.example.com";
  state.reachable = true;
  state.fallbacks = [];
  state.saved = [];
  state.primaryHeaders = {};
  state.probeApiBase.mockReset();
  state.saveApiBase.mockReset();
  state.confirmUnsentSendLoss.mockReset();
  state.noteServerReachable.mockReset();
  state.confirmUnsentSendLoss.mockResolvedValue(true);
  setReachable(true);
  setApiBase("https://primary.example.com");
});

afterEach(() => {
  setReachable(true);
});

describe("failoverStateStore defaults", () => {
  it("exposes safe reachable defaults before any driver is registered", () => {
    expect(failoverStateStore.getSnapshot()).toMatchObject({
      reachable: true,
      candidate: null,
      probing: false,
      switching: false,
      dismissed: false,
      inlineCount: 0,
    });
  });
});

describe("failoverCandidates", () => {
  it("returns empty when no fallback URLs are configured", () => {
    expect(failoverCandidates()).toEqual([]);
  });

  it("returns fallback servers with stored custom headers when on primary", () => {
    state.fallbacks = ["https://backup-1.example.com", "https://backup-2.example.com"];
    state.saved = [
      { apiBase: "https://backup-1.example.com", headers: { "x-access-key": "secret" } },
    ];
    expect(failoverCandidates()).toEqual([
      {
        apiBase: "https://backup-1.example.com",
        host: "backup-1.example.com",
        headers: { "x-access-key": "secret" },
        isPrimaryReturn: false,
      },
      {
        apiBase: "https://backup-2.example.com",
        host: "backup-2.example.com",
        headers: {},
        isPrimaryReturn: false,
      },
    ]);
  });

  it("returns the primary server when currently on a configured fallback server", () => {
    state.fallbacks = ["https://backup.example.com"];
    state.primaryHeaders = { "x-primary": "1" };
    state.apiBase = "https://backup.example.com";
    expect(failoverCandidates()).toEqual([
      {
        apiBase: "https://primary.example.com",
        host: "primary.example.com",
        headers: { "x-primary": "1" },
        isPrimaryReturn: true,
      },
    ]);
  });
});

describe("probeFailoverServer", () => {
  it("does not probe when the server is reachable or no fallbacks exist", async () => {
    state.fallbacks = ["https://backup.example.com"];
    await expect(probeFailoverServer()).resolves.toBeNull();
    expect(state.probeApiBase).not.toHaveBeenCalled();

    state.fallbacks = [];
    setReachable(false);
    await expect(probeFailoverServer()).resolves.toBeNull();
    expect(state.probeApiBase).not.toHaveBeenCalled();
  });

  it("deduplicates concurrent probes and returns the first healthy candidate", async () => {
    state.fallbacks = ["https://backup-1.example.com", "https://backup-2.example.com"];
    const probe = deferred<{ ok: true; url: string }>();
    state.probeApiBase.mockImplementation(() => probe.promise);

    state.reachable = false;
    const first = probeFailoverServer();
    const second = probeFailoverServer();
    expect(state.probeApiBase).toHaveBeenCalledTimes(1);

    probe.resolve({ ok: true, url: "https://backup-1.example.com" });
    await expect(first).resolves.toEqual({
      apiBase: "https://backup-1.example.com",
      host: "backup-1.example.com",
      headers: {},
      isPrimaryReturn: false,
    });
    await expect(second).resolves.toEqual({
      apiBase: "https://backup-1.example.com",
      host: "backup-1.example.com",
      headers: {},
      isPrimaryReturn: false,
    });
  });

  it("discards a stale probe result when the primary server becomes reachable again", async () => {
    state.fallbacks = ["https://backup.example.com"];
    const probe = deferred<{ ok: true; url: string }>();
    state.probeApiBase.mockImplementation(() => probe.promise);

    state.reachable = false;
    const pending = probeFailoverServer();
    setReachable(true);
    probe.resolve({ ok: true, url: "https://backup.example.com" });
    await expect(pending).resolves.toBeNull();
  });

  it("discards a stale probe result when the active apiBase changes", async () => {
    state.fallbacks = ["https://backup.example.com"];
    const probe = deferred<{ ok: true; url: string }>();
    state.probeApiBase.mockImplementation(() => probe.promise);

    state.reachable = false;
    const pending = probeFailoverServer();
    setApiBase("https://other.example.com");
    probe.resolve({ ok: true, url: "https://backup.example.com" });
    await expect(pending).resolves.toBeNull();
  });
});

describe("switchToFailoverServer", () => {
  it("cancels cleanly when unsent send loss confirmation is declined", async () => {
    state.confirmUnsentSendLoss.mockResolvedValue(false);
    const result = await switchToFailoverServer({
      apiBase: "https://backup.example.com",
      headers: {},
    });
    expect(result).toEqual({ ok: false, cancelled: true });
    expect(state.confirmUnsentSendLoss).toHaveBeenCalledWith("server-switch");
    expect(state.saveApiBase).not.toHaveBeenCalled();
    expect(state.noteServerReachable).not.toHaveBeenCalled();
  });

  it("saves the failover server and marks reachability true on success", async () => {
    state.saveApiBase.mockResolvedValue({ ok: true, url: "https://backup.example.com" });
    const result = await switchToFailoverServer({
      apiBase: "https://backup.example.com",
      headers: { "x-key": "abc" },
    });
    expect(result).toEqual({ ok: true, url: "https://backup.example.com" });
    expect(state.saveApiBase).toHaveBeenCalledWith("https://backup.example.com", {
      "x-key": "abc",
    });
    expect(state.noteServerReachable).toHaveBeenCalledWith(true);
  });

  it("returns the error without marking reachable when saveApiBase fails", async () => {
    state.saveApiBase.mockResolvedValue({ ok: false, error: "Could not save" });
    const result = await switchToFailoverServer({
      apiBase: "https://backup.example.com",
      headers: {},
    });
    expect(result).toEqual({ ok: false, error: "Could not save" });
    expect(state.noteServerReachable).not.toHaveBeenCalled();
  });
});

describe("shouldShowFailoverBanner", () => {
  const visible = {
    reachable: false,
    hasCandidate: true,
    dismissed: false,
    inlineActive: false,
    pathname: "/",
  };

  it("shows when offline with a healthy candidate and no inline UI active", () => {
    expect(shouldShowFailoverBanner(visible)).toBe(true);
  });

  it("hides when reachable, no candidate, dismissed, inlineActive, or on /server", () => {
    expect(shouldShowFailoverBanner({ ...visible, reachable: true })).toBe(false);
    expect(shouldShowFailoverBanner({ ...visible, hasCandidate: false })).toBe(false);
    expect(shouldShowFailoverBanner({ ...visible, dismissed: true })).toBe(false);
    expect(shouldShowFailoverBanner({ ...visible, inlineActive: true })).toBe(false);
    expect(shouldShowFailoverBanner({ ...visible, pathname: "/server" })).toBe(false);
  });
});
