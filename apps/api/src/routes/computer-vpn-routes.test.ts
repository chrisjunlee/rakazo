import { createRouterClient } from "@orpc/server";
import type { Actor } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";

function makeActor(overrides?: Partial<Actor>): Actor {
  return {
    userId: "user-1",
    spaceId: "space-a",
    email: "member@example.test",
    isDeploymentOwner: false,
    ...overrides,
  };
}

function makeDeps(overrides?: {
  prisma?: Record<string, unknown>;
  env?: Partial<RouterDeps["env"]>;
  getBot?: (actor: Actor, botId: string) => Promise<unknown>;
}) {
  const publishSpaceChange = vi.fn(async () => {});
  const prisma = {
    space: {
      findUnique: vi.fn(async () => null),
    },
    user: {
      findUnique: vi.fn(async () => ({ email: "member@example.test", emailVerified: true })),
    },
    bot: {
      findFirst: vi.fn(async () => ({
        id: "bot-1",
        spaceId: "space-a",
        userId: "user-1",
        archivedAt: null,
        computerId: "comp-1",
        computer: {
          id: "comp-1",
          scope: "dedicated",
          homeKey: "home-1",
          state: "running",
          vpnProfile: "wg-jp",
          vpnLocked: true,
          vpnFallbackProfiles: ["wg-sg"],
          vpnAutoFallback: false,
        },
      })),
      findMany: vi.fn(async () => [
        {
          id: "bot-1",
          computer: {
            id: "comp-1",
            scope: "dedicated",
            homeKey: "home-1",
            state: "running",
            vpnProfile: "wg-jp",
            vpnLocked: true,
            vpnFallbackProfiles: ["wg-sg"],
            vpnAutoFallback: false,
          },
        },
      ]),
    },
    computer: {
      update: vi.fn(async (args: { data: Record<string, unknown> }) => ({
        id: "comp-1",
        scope: "dedicated",
        homeKey: "home-1",
        state: "running",
        vpnProfile: args.data.vpnProfile ?? "wg-jp",
        vpnLocked: args.data.vpnLocked ?? true,
        vpnFallbackProfiles: args.data.vpnFallbackProfiles ?? [],
        vpnAutoFallback: args.data.vpnAutoFallback ?? false,
      })),
    },
    vpnSwitchPrompt: {
      findMany: vi.fn(async () => []),
      findFirst: vi.fn(async () => null),
      updateMany: vi.fn(async () => ({ count: 1 })),
      update: vi.fn(async () => ({})),
    },
    ...overrides?.prisma,
  } as unknown as PrismaClient;

  const deps = {
    prisma,
    events: { publishSpaceChange },
    env: {
      sandboxProvider: "docker",
      sandboxSupervisorUrl: "http://supervisor.test",
      sandboxSupervisorToken: "test-token",
      adminEmails: ["admin@example.test"],
      ...overrides?.env,
    },
    resolveActor: vi.fn(async () => makeActor()),
    reposFor: vi.fn(() => ({
      getBot:
        overrides?.getBot ??
        vi.fn(async () => ({
          id: "bot-1",
          computer: {
            id: "comp-1",
            scope: "dedicated",
            homeKey: "home-1",
            state: "running",
            vpnProfile: "wg-jp",
            vpnLocked: true,
            vpnFallbackProfiles: ["wg-sg"],
            vpnAutoFallback: false,
          },
        })),
    })),
  } as unknown as RouterDeps & {
    resolveActor: unknown;
    reposFor: unknown;
  };

  return { deps, prisma, publishSpaceChange };
}

function makeSupervisorStatus() {
  return {
    supported: true,
    killSwitchAvailable: true,
    hostIp: "198.51.100.1",
    hostCountry: "US",
    profiles: [
      {
        id: "wg-jp",
        name: "wg-jp",
        owner: "space-a",
        countryCode: "JP",
        countryName: "Japan",
        serverLabel: "JP#1",
        up: false,
        handshakeAgeSec: 90,
      },
      {
        id: "wg-sg",
        name: "wg-sg",
        owner: "space-a",
        countryCode: "SG",
        countryName: "Singapore",
        serverLabel: "SG#1",
        up: true,
        handshakeAgeSec: 4,
      },
      {
        id: "wg-other-space",
        name: "wg-other-space",
        owner: "space-b",
        countryCode: "DE",
        countryName: "Germany",
        serverLabel: "DE#1",
        up: true,
        handshakeAgeSec: 2,
      },
    ],
    bridges: {},
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("computerVpnRoutes", () => {
  it("enforces admin permission on setupVpn", async () => {
    const { deps } = makeDeps();
    const memberClient = createRouterClient(createRouter(deps), {
      context: { actor: makeActor({ email: "member@example.test", isDeploymentOwner: false }) },
    });

    await expect(memberClient.computer.setupVpn()).rejects.toMatchObject({ code: "FORBIDDEN" });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/vpn/setup")) return Response.json(makeSupervisorStatus());
        return Response.json(makeSupervisorStatus());
      }),
    );

    const adminDeps = makeDeps({
      prisma: {
        space: { findUnique: vi.fn(async () => null) },
        user: {
          findUnique: vi.fn(async () => ({ email: "admin@example.test", emailVerified: true })),
        },
      },
    });
    const adminClient = createRouterClient(createRouter(adminDeps.deps), {
      context: { actor: makeActor({ email: "admin@example.test" }) },
    });
    const overview = await adminClient.computer.setupVpn();
    expect(overview.supported).toBe(true);
    expect(overview.profiles.map((p) => p.id)).toEqual(["wg-jp", "wg-sg"]);
  });

  it("blocks assigning another Space's VPN profile and blocks switching to Direct while locked", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(makeSupervisorStatus())),
    );
    const { deps } = makeDeps();
    const client = createRouterClient(createRouter(deps), {
      context: { actor: makeActor() },
    });

    await expect(
      client.computer.setVpn({ botId: "bot-1", profile: "wg-other-space", locked: true }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    await expect(
      client.computer.setVpn({ botId: "bot-1", profile: null, locked: false }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("atomically switches fallback VPN on resolveVpnSwitchPrompt and rolls back if supervisor fails", async () => {
    const promptUpdate = vi.fn(async () => ({}));
    const { deps, publishSpaceChange } = makeDeps({
      prisma: {
        space: { findUnique: vi.fn(async () => null) },
        vpnSwitchPrompt: {
          findMany: vi.fn(async () => []),
          findFirst: vi.fn(async () => ({
            id: "prompt-1",
            spaceId: "space-a",
            computerId: "comp-1",
            status: "pending",
            failedProfile: "wg-jp",
            suggestedProfile: "wg-sg",
            computer: {
              id: "comp-1",
              homeKey: "home-1",
              vpnProfile: "wg-jp",
              vpnLocked: true,
              vpnFallbackProfiles: ["wg-sg"],
              vpnAutoFallback: false,
            },
          })),
          updateMany: vi.fn(async () => ({ count: 1 })),
          update: promptUpdate,
        },
      },
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith("/vpn/status")) return Response.json(makeSupervisorStatus());
        if (url.includes("/vpn/homes/home-1") && init?.method === "PUT") {
          return Response.json({ error: "supervisor down" }, { status: 502 });
        }
        return Response.json({});
      }),
    );

    const client = createRouterClient(createRouter(deps), {
      context: { actor: makeActor() },
    });
    await expect(
      client.computer.resolveVpnSwitchPrompt({
        promptId: "prompt-1",
        action: "switch",
        targetProfile: "wg-sg",
      }),
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(promptUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "prompt-1" },
        data: expect.objectContaining({ status: "pending" }),
      }),
    );

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith("/vpn/status")) return Response.json(makeSupervisorStatus());
        if (url.includes("/vpn/homes/home-1") && init?.method === "PUT") {
          return Response.json({
            bridge: "rakazo-c1234567",
            profile: "wg-sg",
            locked: true,
            running: true,
            state: "vpn",
            exitIp: "198.51.100.77",
            exitCountry: "SG",
          });
        }
        return Response.json({});
      }),
    );

    const overview = await client.computer.resolveVpnSwitchPrompt({
      promptId: "prompt-1",
      action: "switch",
      targetProfile: "wg-sg",
      enableAutoFallback: true,
    });
    expect(overview.supported).toBe(true);
    expect(publishSpaceChange).toHaveBeenCalledWith("space-a", "vpn");
  });
});
