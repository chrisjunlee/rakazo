import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { resolveSupervisorToken } from "@rakazo/core/node/secrets-guard";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  computerBridgeNameFor,
  containerCreateOptions,
  IPV6_DISABLE_SYSCTLS,
} from "./computer-spec.js";
import { computerIpv6SysctlsMatch } from "./vpn-boot.js";

const mocks = vi.hoisted(() => ({
  docker: {
    info: vi.fn(),
    getContainer: vi.fn(),
    getImage: vi.fn(),
    getNetwork: vi.fn(),
    createNetwork: vi.fn(),
    createContainer: vi.fn(),
    listContainers: vi.fn(),
    listNetworks: vi.fn(),
  },
  verifyRestrictedEgress: vi.fn(),
}));

vi.mock("dockerode", () => ({
  default: vi.fn().mockImplementation(function DockerMock() {
    return mocks.docker;
  }),
}));

vi.mock("./egress-probe.js", () => ({
  EgressNotEnforced: class EgressNotEnforced extends Error {},
  verifyRestrictedEgress: mocks.verifyRestrictedEgress,
}));

describe("supervisor VPN boot, routes, and setup hardening", () => {
  let tmpDir: string;
  let sockPath: string;
  let markerPath: string;
  let unixServer: http.Server | undefined;

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    tmpDir = mkdtempSync(path.join(tmpdir(), "rakazo-vpn-test-"));
    sockPath = path.join(tmpDir, "vpn.sock");
    markerPath = path.join(tmpDir, ".vpn-active");
    vi.stubEnv("RAKAZO_VPN_SOCK", sockPath);
    vi.stubEnv("RAKAZO_VPN_REQUIRED", "");
    vi.stubEnv("SANDBOX_SUPERVISOR_TOKEN", "test-supervisor-token-0123456789abcdef");
    vi.stubEnv("SANDBOX_COMPUTER_EGRESS", "restricted");
    vi.stubEnv("SANDBOX_COMPUTER_DNS", "1.1.1.1,1.0.0.1");
    mocks.docker.info.mockResolvedValue({
      OSType: "linux",
      OperatingSystem: "Ubuntu 24.04",
      SecurityOptions: ["name=seccomp,profile=builtin"],
    });
    mocks.docker.getImage.mockReturnValue({
      inspect: vi.fn().mockResolvedValue({ Id: "img-1" }),
    });
    mocks.verifyRestrictedEgress.mockResolvedValue(undefined);
  });

  afterEach(async () => {
    if (unixServer) {
      await new Promise<void>((resolve) => unixServer!.close(() => resolve()));
      unixServer = undefined;
    }
    vi.unstubAllEnvs();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  async function startFakeVpnSocket(
    handler: (req: http.IncomingMessage, body: string) => { status: number; body: unknown },
  ) {
    unixServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(Buffer.from(c)));
      req.on("end", () => {
        const result = handler(req, Buffer.concat(chunks).toString("utf-8"));
        res.statusCode = result.status;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(result.body));
      });
    });
    await new Promise<void>((resolve) => unixServer!.listen(sockPath, resolve));
  }

  it("validates public IPv4 DNS servers and rejects RFC1918/IPv6-only DNS", async () => {
    const { hasPublicIpv4Dns, isPublicIpv4DnsServer } = await import("./vpn-boot.js");
    expect(isPublicIpv4DnsServer("1.1.1.1")).toBe(true);
    expect(isPublicIpv4DnsServer("8.8.8.8")).toBe(true);
    expect(isPublicIpv4DnsServer("10.2.0.1")).toBe(false);
    expect(isPublicIpv4DnsServer("127.0.0.1")).toBe(false);
    expect(isPublicIpv4DnsServer("169.254.169.254")).toBe(false);
    expect(isPublicIpv4DnsServer("192.168.1.1")).toBe(false);
    expect(isPublicIpv4DnsServer("172.16.0.1")).toBe(false);
    expect(isPublicIpv4DnsServer("2606:4700:4700::1111")).toBe(false);

    expect(hasPublicIpv4Dns(undefined)).toBe(false);
    expect(hasPublicIpv4Dns([])).toBe(false);
    expect(hasPublicIpv4Dns(["2606:4700:4700::1111"])).toBe(false);
    expect(hasPublicIpv4Dns(["10.2.0.1", "192.168.1.1"])).toBe(false);
    // Docker only forwards to the first 3 servers.
    expect(hasPublicIpv4Dns(["10.2.0.1", "10.2.0.2", "10.2.0.3", "1.1.1.1"])).toBe(false);
    expect(hasPublicIpv4Dns(["10.2.0.1", "1.1.1.1"])).toBe(true);
  });

  it("fails closed when socket is absent and RAKAZO_VPN_REQUIRED or .vpn-active marker is set", async () => {
    vi.stubEnv("RAKAZO_VPN_REQUIRED", "true");
    let boot = await import("./vpn-boot.js");
    await expect(boot.verifyBotVpnBeforeStart("bot-1")).rejects.toThrow(/RAKAZO_VPN_REQUIRED/);

    vi.resetModules();
    vi.stubEnv("RAKAZO_VPN_REQUIRED", "");
    writeFileSync(markerPath, "locked\n");
    boot = await import("./vpn-boot.js");
    await expect(boot.verifyBotVpnBeforeStart("bot-1")).rejects.toThrow(/active lock marker/);

    vi.resetModules();
    rmSync(markerPath);
    boot = await import("./vpn-boot.js");
    await expect(boot.verifyBotVpnBeforeStart("bot-1")).resolves.toBeNull();
  });

  it("refuses locked bot start when SANDBOX_COMPUTER_DNS lacks public IPv4 or egress is unverified", async () => {
    const bridge = computerBridgeNameFor("bot-locked");
    await startFakeVpnSocket(() => ({
      status: 200,
      body: {
        hostIp: "198.51.100.1",
        hostCountry: "US",
        profiles: [
          {
            id: "wg-jp",
            name: "JP",
            countryCode: "JP",
            countryName: "Japan",
            serverLabel: "JP#1",
            iface: "wgrk_111111",
            up: true,
            handshakeAgeSec: 5,
          },
        ],
        bridges: {
          [bridge]: {
            bridge,
            profile: "wg-jp",
            locked: true,
            running: false,
            containerName: null,
            state: "stopped",
            exitIp: null,
            exitCountry: null,
            probedAt: null,
          },
        },
      },
    }));

    vi.stubEnv("SANDBOX_COMPUTER_DNS", "2606:4700:4700::1111");
    const { ensureComputerEgress } = await import("./egress.js");
    await ensureComputerEgress();
    const { verifyBotVpnBeforeStart } = await import("./vpn-boot.js");
    await expect(verifyBotVpnBeforeStart("bot-locked")).rejects.toThrow(/public IPv4 resolver/);
  });

  it("never spawns Privileged containers or mutates computerDns in vpn-setup", async () => {
    vi.stubEnv("SANDBOX_COMPUTER_DNS", "");
    const { getVpnSetupDiagnostics, setupHostVpn, syncActiveVpnRuntime } = await import(
      "./vpn-setup.js"
    );
    const { computerDns } = await import("./context.js");

    const diag = await getVpnSetupDiagnostics();
    expect(diag.canAutoInstall).toBe(false);
    expect(diag.dnsConfigured).toBe(false);
    expect(diag.vpnManagerRunning).toBe(false);
    expect(diag.reason).toContain("SANDBOX_COMPUTER_DNS");

    await syncActiveVpnRuntime();
    expect(computerDns).toBeUndefined();
    expect(mocks.docker.createContainer).not.toHaveBeenCalled();

    await expect(setupHostVpn()).rejects.toThrow(/SANDBOX_COMPUTER_DNS/);
    expect(mocks.docker.createContainer).not.toHaveBeenCalled();
  });

  it("rejects PUT /vpn/homes/:homeKey when running container has empty HostConfig.Dns", async () => {
    await startFakeVpnSocket((req) => {
      if (req.url === "/status") {
        return {
          status: 200,
          body: { hostIp: "1.2.3.4", hostCountry: "US", profiles: [], bridges: {} },
        };
      }
      return {
        status: 200,
        body: {
          bridge: computerBridgeNameFor("bot-live"),
          profile: "wg-jp",
          locked: true,
          running: true,
          containerName: "rakazo-bot-bot-live",
          state: "vpn",
          exitIp: null,
          exitCountry: null,
          probedAt: null,
        },
      };
    });

    mocks.docker.getContainer.mockReturnValue({
      inspect: vi.fn().mockResolvedValue({
        State: { Running: true },
        HostConfig: { Dns: [] },
      }),
    });

    const { ensureComputerEgress } = await import("./egress.js");
    await ensureComputerEgress();
    const { supervisorApp } = await import("./index.js");

    const res = await supervisorApp.request("/vpn/homes/bot-live", {
      method: "PUT",
      headers: {
        authorization: `Bearer ${resolveSupervisorToken(process.env)}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ profile: "wg-jp", locked: true }),
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: expect.stringMatching(/Stop and restart the computer/),
    });
  });

  it("applies IPV6_DISABLE_SYSCTLS when disableIpv6 is true and matches sysctls", () => {
    const opts = containerCreateOptions({
      name: "rakazo-bot-x",
      image: "rakazo/computer:local",
      botId: "x",
      spaceId: "s",
      homePath: "/data/homes/x",
      disableIpv6: true,
    });
    expect(opts.HostConfig.Sysctls).toEqual(IPV6_DISABLE_SYSCTLS);
    expect(computerIpv6SysctlsMatch(opts.HostConfig.Sysctls, true)).toBe(true);
    expect(computerIpv6SysctlsMatch(undefined, true)).toBe(false);
    expect(computerIpv6SysctlsMatch(undefined, false)).toBe(true);
  });
});
