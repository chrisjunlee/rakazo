import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import { bridgeNameForHomeKey } from "../computer-vpn.js";
import { evaluateVpnStatusSnapshot, runMonitorLeader } from "./vpn-monitor.js";

function makeMonitorFixtures(options: {
  vpnAutoFallback: boolean;
  vpnFallbackProfiles?: string[];
  bridgeState: "vpn" | "blocked" | "fallback" | "starting" | "stopped";
  jpUp?: boolean;
  sgUp?: boolean;
}) {
  const createdPrompts: Array<Record<string, unknown>> = [];
  const computerUpdates: Array<Record<string, unknown>> = [];
  const resolvedUpdates: Array<Record<string, unknown>> = [];
  const publishedSpaces: Array<[string, string]> = [];
  const setHomeVpnCalls: Array<[string, { profile: string | null; locked: boolean }]> = [];

  const prisma = {
    computer: {
      findMany: vi.fn(async () => [
        {
          id: "comp-1",
          spaceId: "space-1",
          homeKey: "home-1",
          state: "running",
          vpnProfile: "wg-jp",
          vpnLocked: true,
          vpnFallbackProfiles: options.vpnFallbackProfiles ?? ["wg-sg"],
          vpnAutoFallback: options.vpnAutoFallback,
          bots: [{ id: "bot-1" }],
        },
      ]),
      update: vi.fn(async (args: { data: Record<string, unknown> }) => {
        computerUpdates.push(args.data);
        return args.data;
      }),
    },
    vpnSwitchPrompt: {
      findFirst: vi.fn(async () => null),
      create: vi.fn(async (args: { data: Record<string, unknown> }) => {
        createdPrompts.push(args.data);
        return { id: "prompt-1", ...args.data };
      }),
      update: vi.fn(async () => ({ id: "prompt-1" })),
      updateMany: vi.fn(
        async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
          resolvedUpdates.push(args);
          return { count: 0 };
        },
      ),
    },
  } as unknown as PrismaClient;

  const bridge = bridgeNameForHomeKey("home-1");
  const status = {
    supported: true,
    killSwitchAvailable: true,
    hostIp: "198.51.100.1",
    hostCountry: "US",
    profiles: [
      {
        id: "wg-jp",
        name: "wg-jp",
        owner: null,
        countryCode: "JP",
        countryName: "Japan",
        serverLabel: "JP#1",
        up: options.jpUp ?? false,
        handshakeAgeSec: 120,
        failReason: options.jpUp ? null : "unreachable",
      },
      {
        id: "wg-sg",
        name: "wg-sg",
        owner: null,
        countryCode: "SG",
        countryName: "Singapore",
        serverLabel: "SG#1",
        up: options.sgUp ?? true,
        handshakeAgeSec: 5,
        failReason: null,
      },
    ],
    bridges: {
      [bridge]: {
        bridge,
        profile: "wg-jp",
        locked: true,
        running: options.bridgeState !== "stopped",
        state: options.bridgeState,
        exitIp: options.bridgeState === "vpn" ? "203.0.113.10" : null,
        exitCountry: options.bridgeState === "vpn" ? "JP" : null,
      },
    },
  };

  return {
    prisma,
    status,
    createdPrompts,
    computerUpdates,
    resolvedUpdates,
    publishedSpaces,
    setHomeVpnCalls,
    deps: {
      prisma,
      env: { sandboxProvider: "docker" },
      events: {
        publishSpaceChange: vi.fn(async (spaceId: string, kind: string) => {
          publishedSpaces.push([spaceId, kind]);
        }),
      },
      setHomeVpn: vi.fn(
        async (_env, homeKey: string, policy: { profile: string | null; locked: boolean }) => {
          setHomeVpnCalls.push([homeKey, policy]);
          return {
            bridge,
            profile: policy.profile,
            locked: policy.locked,
            running: true,
            state: "starting" as const,
            exitIp: null,
            exitCountry: null,
          };
        },
      ),
    },
  };
}

describe("VPN fallback monitor", () => {
  it("skips the event stream until the supervisor has a VPN manager", async () => {
    const fx = makeMonitorFixtures({ vpnAutoFallback: false, bridgeState: "stopped" });
    const controller = new AbortController();
    const requests: string[] = [];
    let supported = false;
    vi.useFakeTimers();
    vi.stubGlobal("fetch", async (url: string) => {
      const path = new URL(url).pathname;
      requests.push(path);
      if (path === "/vpn/status") return Response.json({ ...fx.status, supported });
      return new Response("", { status: supported ? 200 : 503 });
    });
    const running = runMonitorLeader(
      {
        ...fx.deps,
        env: {
          sandboxProvider: "docker",
          sandboxSupervisorUrl: "http://supervisor.example.test",
          sandboxSupervisorToken: "example-token",
        },
      },
      controller.signal,
    );
    try {
      await vi.advanceTimersByTimeAsync(10_000);
      expect(requests).toEqual(["/vpn/status"]);
      supported = true;
      await vi.advanceTimersByTimeAsync(50_000);
      expect(requests).toContain("/vpn/events");
    } finally {
      controller.abort();
      await running;
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("keeps Kill Switch active and creates a permission prompt by default when primary VPN fails", async () => {
    const fx = makeMonitorFixtures({ vpnAutoFallback: false, bridgeState: "blocked" });
    await evaluateVpnStatusSnapshot(fx.deps, fx.status, new Map());

    expect(fx.setHomeVpnCalls).toEqual([]);
    expect(fx.createdPrompts).toEqual([
      expect.objectContaining({
        spaceId: "space-1",
        computerId: "comp-1",
        botId: "bot-1",
        failedProfile: "wg-jp",
        suggestedProfile: "wg-sg",
        status: "pending",
      }),
    ]);
    expect(fx.publishedSpaces).toEqual([["space-1", "vpn"]]);
  });

  it("auto-switches immediately to the first healthy configured fallback when vpnAutoFallback is enabled", async () => {
    const fx = makeMonitorFixtures({ vpnAutoFallback: true, bridgeState: "blocked" });
    await evaluateVpnStatusSnapshot(fx.deps, fx.status, new Map());

    expect(fx.setHomeVpnCalls).toEqual([["home-1", { profile: "wg-sg", locked: true }]]);
    expect(fx.computerUpdates).toEqual([{ vpnProfile: "wg-sg", vpnFallbackProfiles: ["wg-jp"] }]);
    expect(fx.createdPrompts).toEqual([
      expect.objectContaining({
        status: "auto_switched",
        failedProfile: "wg-jp",
        resolvedProfile: "wg-sg",
      }),
    ]);
    expect(fx.publishedSpaces).toEqual([["space-1", "vpn"]]);
  });

  it("does not silently auto-switch to an unconfigured Space profile", async () => {
    const fx = makeMonitorFixtures({
      vpnAutoFallback: true,
      vpnFallbackProfiles: [],
      bridgeState: "blocked",
    });
    await evaluateVpnStatusSnapshot(fx.deps, fx.status, new Map());

    expect(fx.setHomeVpnCalls).toEqual([]);
    expect(fx.createdPrompts).toEqual([
      expect.objectContaining({
        status: "pending",
        failedProfile: "wg-jp",
        suggestedProfile: "wg-sg",
      }),
    ]);
  });

  it("ignores starting and stopped bridges so fresh boots never trigger false failure prompts", async () => {
    const fx = makeMonitorFixtures({ vpnAutoFallback: false, bridgeState: "starting", jpUp: true });
    await evaluateVpnStatusSnapshot(fx.deps, fx.status, new Map());

    expect(fx.createdPrompts).toEqual([]);
    expect(fx.setHomeVpnCalls).toEqual([]);
  });
});
