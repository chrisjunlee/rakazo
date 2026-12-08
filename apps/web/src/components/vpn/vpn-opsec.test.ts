import type { BotVpnStatus, ComputerVpnOverview } from "@rakazo/contracts";
import { expect, it } from "vitest";
import {
  dismissibleOpsecWarningIds,
  duplicateProfileIps,
  filterIgnoredOpsecWarnings,
  isOpsecWarningIgnorable,
  vpnOpsecWarnings,
} from "./vpn-opsec";

function bot(botId: string, patch: Partial<BotVpnStatus> = {}): BotVpnStatus {
  return {
    botId,
    computerId: `computer-${botId}`,
    computerMode: "dedicated",
    vpnProfile: "de-1",
    vpnLocked: false,
    state: "vpn",
    exitIp: `203.0.113.${botId.length}`,
    exitCountry: "DE",
    ...patch,
  };
}

function overview(bots: BotVpnStatus[]): ComputerVpnOverview {
  return {
    supported: true,
    killSwitchAvailable: true,
    hostIp: "198.51.100.7",
    hostCountry: "US",
    profiles: [
      {
        id: "de-1",
        name: "de-1",
        countryCode: "DE",
        countryName: "Germany",
        serverLabel: "Berlin",
        up: true,
        handshakeAgeSec: 3,
        shared: false,
      },
    ],
    bots: Object.fromEntries(bots.map((status) => [status.botId, status])),
  };
}

const names = (botId: string) => botId.toUpperCase();

it("warns when two bots on different computers come out from one address", () => {
  const warnings = vpnOpsecWarnings(
    overview([bot("a", { exitIp: "203.0.113.9" }), bot("b", { exitIp: "203.0.113.9" })]),
    names,
  );
  expect(warnings).toEqual([
    expect.objectContaining({
      kind: "shared-ip",
      botIds: ["a", "b"],
      message: "Warning: These two bots are sharing the same IP address: A and B.",
    }),
  ]);
});

it("does not count bots on one team computer as sharing", () => {
  const warnings = vpnOpsecWarnings(
    overview([
      bot("a", { computerId: "team", exitIp: "203.0.113.9" }),
      bot("b", { computerId: "team", exitIp: "203.0.113.9" }),
    ]),
    names,
  );
  expect(warnings).toEqual([]);
});

it("flags a dropped VPN, a bot without one and a VPN that comes out elsewhere", () => {
  const kinds = vpnOpsecWarnings(
    overview([
      bot("aa", { state: "fallback", exitIp: "198.51.100.7" }),
      bot("bbb", { vpnProfile: null, state: "direct", exitIp: null }),
      bot("cccc", { exitCountry: "NL" }),
    ]),
    names,
  ).map((warning) => warning.kind);
  // The first two leave from the server's own address too.
  expect(kinds.sort()).toEqual(["leak", "no-vpn", "shared-ip", "wrong-country"]);
});

it("ignores stopped and blocked computers", () => {
  expect(
    vpnOpsecWarnings(
      overview([bot("a", { state: "stopped" }), bot("b", { state: "blocked", exitIp: null })]),
      names,
    ),
  ).toEqual([]);
});

it("finds VPN files that come out at the same address", () => {
  const state = overview([]);
  const first = state.profiles[0];
  if (!first) throw new Error("fixture");
  state.profiles = [
    { ...first, exitIp: "203.0.113.1" },
    { ...first, id: "de-2", exitIp: "203.0.113.1" },
    { ...first, id: "de-3", exitIp: "203.0.113.2" },
  ];
  expect([...duplicateProfileIps(state)]).toEqual(["203.0.113.1"]);
});

it("filters dismissed non-leak warnings while keeping leak warnings visible", () => {
  const warnings = vpnOpsecWarnings(
    overview([
      bot("aa", { state: "fallback", exitIp: "198.51.100.7" }),
      bot("bbb", { exitIp: "203.0.113.9" }),
      bot("ccc", { exitIp: "203.0.113.9" }),
      bot("ddd", { exitCountry: "NL" }),
    ]),
    names,
  );
  const shared = warnings.find((warning) => warning.kind === "shared-ip")!;
  const leak = warnings.find((warning) => warning.kind === "leak")!;
  const wrongCountry = warnings.find((warning) => warning.kind === "wrong-country")!;

  expect(isOpsecWarningIgnorable(shared)).toBe(true);
  expect(isOpsecWarningIgnorable(wrongCountry)).toBe(true);
  expect(isOpsecWarningIgnorable(leak)).toBe(false);
  expect(dismissibleOpsecWarningIds(warnings)).not.toContain(leak.id);

  const filtered = filterIgnoredOpsecWarnings(warnings, new Set([shared.id, leak.id]));
  expect(filtered.map((warning) => warning.id)).not.toContain(shared.id);
  expect(filtered.map((warning) => warning.id)).toContain(leak.id);
  expect(filtered.map((warning) => warning.id)).toContain(wrongCountry.id);
});
