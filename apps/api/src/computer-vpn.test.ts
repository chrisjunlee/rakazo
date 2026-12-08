import type { PrismaClient } from "@rakazo/db";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addVpnProfiles,
  assembleVpnOverview,
  bridgeNameForHomeKey,
  endpointHost,
  fetchSupervisorVpnStatus,
  isBlockedVpnEndpointIp,
  reconcileAllComputerVpns,
  setSupervisorHomeVpn,
  validateWireGuardEndpoints,
  visibleVpnProfiles,
} from "./computer-vpn.js";

afterEach(() => vi.unstubAllGlobals());

it("sends the saved Kill Switches again when the supervisor was not ready the first time", async () => {
  const prisma = {
    computer: {
      findMany: async () => [{ homeKey: "home-1", vpnProfile: "vpn-1", vpnLocked: true }],
    },
  } as unknown as PrismaClient;
  const send = vi
    .fn<(url: string, init: RequestInit) => Promise<Response>>()
    .mockRejectedValueOnce(new Error("connection refused"))
    .mockResolvedValueOnce(new Response("{}", { status: 503 }))
    .mockResolvedValue(new Response("{}"));
  vi.stubGlobal("fetch", send);

  await reconcileAllComputerVpns(
    prisma,
    {
      sandboxProvider: "docker",
      sandboxSupervisorUrl: "http://supervisor.test",
      sandboxSupervisorToken: "test-token",
    },
    async () => {},
  );

  expect(send).toHaveBeenCalledTimes(3);
  expect(JSON.parse(String(send.mock.calls[2]?.[1].body))).toEqual({
    homes: [{ homeKey: "home-1", profile: "vpn-1", locked: true }],
  });
});

const hostProfile = (id: string, owner: string | null) => ({
  id,
  name: id,
  owner,
  countryCode: "JP",
  countryName: "Japan",
  serverLabel: "JP#1",
  up: true,
  handshakeAgeSec: 3,
});

describe("VPN profiles per Space", () => {
  it("shows a Space its own uploads and the operator's files, never another Space's", () => {
    const profiles = [
      hostProfile("vpn-mine", "space-a"),
      hostProfile("vpn-theirs", "space-b"),
      hostProfile("wg-jp-1", null),
    ];
    expect(visibleVpnProfiles(profiles, "space-a").map((p) => [p.id, p.shared])).toEqual([
      ["vpn-mine", false],
      ["wg-jp-1", true],
    ]);
  });

  it("carries the filtered list and the Kill Switch flag into the overview", () => {
    const overview = assembleVpnOverview(
      [],
      {
        supported: true,
        killSwitchAvailable: true,
        hostIp: null,
        hostCountry: null,
        profiles: [hostProfile("vpn-theirs", "space-b")],
        bridges: {},
      },
      "space-a",
    );
    expect(overview.profiles).toEqual([]);
    expect(overview.killSwitchAvailable).toBe(true);
  });
});

it("reads the VPN server's address from a WireGuard endpoint", () => {
  expect(endpointHost("203.0.113.4:51820")).toBe("203.0.113.4");
  expect(endpointHost("[2001:db8::1]:51820")).toBe("2001:db8::1");
  expect(endpointHost(null)).toBeNull();
});

describe("WireGuard endpoint SSRF / RFC1918 / metadata IP protection", () => {
  const makeConfig = (endpoint: string) =>
    [
      "[Interface]",
      "PrivateKey = AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      "Address = 10.2.0.2/32",
      "[Peer]",
      "PublicKey = BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=",
      `Endpoint = ${endpoint}`,
      "AllowedIPs = 0.0.0.0/0",
    ].join("\n");

  it("rejects RFC1918, loopback, CGNAT, and 169.254.169.254 endpoints before calling supervisor", async () => {
    const blocked = [
      "10.0.0.1:51820",
      "172.16.0.1:51820",
      "192.168.1.1:51820",
      "169.254.169.254:51820",
      "127.0.0.1:51820",
      "100.64.0.1:51820",
      "[::1]:51820",
      "[fe80::1]:51820",
      "[::ffff:169.254.169.254]:51820",
      "metadata.google.internal:51820",
      "localhost:51820",
    ];
    for (const ep of blocked) {
      expect(() => validateWireGuardEndpoints(makeConfig(ep))).toThrow(
        /private, loopback, or metadata|local or metadata/i,
      );
    }

    expect(isBlockedVpnEndpointIp("198.51.100.10")).toBe(false);
    expect(() => validateWireGuardEndpoints(makeConfig("198.51.100.10:51820"))).not.toThrow();

    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith("/vpn/status")) {
        return Response.json({
          supported: true,
          hostIp: "198.51.100.1",
          hostCountry: "US",
          profiles: [],
          bridges: {},
        });
      }
      throw new Error(`unexpected POST ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await addVpnProfiles(
      {
        sandboxProvider: "docker",
        sandboxSupervisorUrl: "http://supervisor.test",
        sandboxSupervisorToken: "token",
      },
      "space-1",
      {
        files: [
          { name: "rfc1918.conf", config: makeConfig("10.12.0.5:51820") },
          { name: "metadata.conf", config: makeConfig("169.254.169.254:51820") },
        ],
      },
    );
    expect(res.added).toEqual([]);
    expect(res.failed).toHaveLength(2);
    expect(res.failed[0]?.message).toMatch(/private, loopback, or metadata/i);
    expect(res.failed[1]?.message).toMatch(/private, loopback, or metadata/i);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("maps supervisor 409 DNS drift responses to ORPC CONFLICT", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          { error: "Stop and restart the computer so SANDBOX_COMPUTER_DNS applies." },
          { status: 409 },
        ),
      ),
    );
    await expect(
      setSupervisorHomeVpn(
        {
          sandboxProvider: "docker",
          sandboxSupervisorUrl: "http://supervisor.test",
          sandboxSupervisorToken: "token",
        },
        "home-1",
        { profile: "wg-jp", locked: true },
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
});

it("keeps a bot without a VPN or Kill Switch in direct state even if the host bridge probe says blocked", () => {
  const overview = assembleVpnOverview(
    [
      {
        id: "bot-vpn",
        computer: {
          id: "comp-vpn",
          scope: "dedicated",
          homeKey: "home-vpn",
          state: "running",
          vpnProfile: "wg-jp-1",
          vpnLocked: true,
        },
      },
      {
        id: "bot-direct",
        computer: {
          id: "comp-team",
          scope: "team",
          homeKey: "home-team",
          state: "running",
          vpnProfile: null,
          vpnLocked: false,
        },
      },
    ],
    {
      supported: true,
      killSwitchAvailable: true,
      hostIp: "198.51.100.1",
      hostCountry: "US",
      profiles: [hostProfile("wg-jp-1", null)],
      bridges: {
        [bridgeNameForHomeKey("home-team")]: {
          bridge: bridgeNameForHomeKey("home-team"),
          profile: null,
          locked: false,
          running: true,
          state: "blocked",
          exitIp: null,
          exitCountry: null,
        },
      },
    },
    "space-a",
  );
  expect(overview.bots["bot-vpn"]?.state).toBe("blocked");
  expect(overview.bots["bot-direct"]?.state).toBe("direct");
});

it("explains missing Docker computers in setup diagnostics when sandboxProvider is not docker", async () => {
  const status = await fetchSupervisorVpnStatus({ sandboxProvider: "e2b" });
  expect(status.supported).toBe(false);
  expect(status.setup?.dockerComputers).toBe(false);
  expect(status.setup?.canAutoInstall).toBe(false);
  expect(status.setup?.reason).toContain("SANDBOX_PROVIDER=docker");
});
