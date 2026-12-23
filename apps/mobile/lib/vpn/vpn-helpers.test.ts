import type { BotVpnStatus, VpnProfileInfo } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import {
  botVpnRowValue,
  vpnProfileSummary,
  vpnRuntimeLabel,
  vpnTestOutcomeText,
} from "./vpn-helpers";

const profile: VpnProfileInfo = {
  id: "us-nyc-01",
  name: "us-nyc",
  countryCode: "us",
  countryName: "United States",
  serverLabel: "NYC",
  up: true,
  handshakeAgeSec: 10,
  shared: false,
  latencyMs: 42,
};

describe("vpn-helpers", () => {
  it("maps runtime states to readable labels", () => {
    expect(vpnRuntimeLabel("direct")).toBe("Direct");
    expect(vpnRuntimeLabel("vpn")).toBe("VPN");
    expect(vpnRuntimeLabel("starting")).toBe("Starting");
    expect(vpnRuntimeLabel("fallback")).toBe("Fallback");
    expect(vpnRuntimeLabel("blocked")).toBe("Blocked");
    expect(vpnRuntimeLabel("stopped")).toBe("Stopped");
  });

  it("formats profile summary with latency, down state, and cooldown", () => {
    expect(vpnProfileSummary(profile)).toBe("US · 42ms");
    expect(
      vpnProfileSummary({
        ...profile,
        up: false,
        latencyMs: null,
        cooldown: { scope: "all", reason: "403", until: 999999, remainingSec: 90, domains: [] },
      }),
    ).toBe("US · Down · Cooldown 2m");
  });

  it("formats bot VPN row value across direct, connected, locked, and blocked", () => {
    expect(botVpnRowValue(undefined, [profile])).toBeUndefined();
    const base: BotVpnStatus = {
      botId: "b-1",
      computerId: "c-1",
      computerMode: "dedicated",
      vpnProfile: null,
      vpnLocked: false,
      state: "direct",
      exitIp: null,
      exitCountry: null,
    };
    expect(botVpnRowValue(base, [profile])).toBe("Direct");
    expect(botVpnRowValue({ ...base, vpnProfile: "us-nyc-01", state: "vpn" }, [profile])).toBe(
      "us-nyc",
    );
    expect(
      botVpnRowValue({ ...base, vpnProfile: "us-nyc-01", vpnLocked: true, state: "vpn" }, [
        profile,
      ]),
    ).toBe("us-nyc · Locked");
    expect(
      botVpnRowValue({ ...base, vpnProfile: "us-nyc-01", state: "blocked" }, [profile]),
    ).toBe("us-nyc · Blocked");
  });

  it("formats VPN test outcomes cleanly", () => {
    expect(
      vpnTestOutcomeText({
        profile,
        outcome: "connected",
        exitIp: "1.2.3.4",
        exitCountry: "us",
        latencyMs: 38,
      }),
    ).toBe("Connected (1.2.3.4 · US · 38ms)");
    expect(
      vpnTestOutcomeText({
        profile,
        outcome: "no_handshake",
        exitIp: null,
        exitCountry: null,
        latencyMs: null,
      }),
    ).toContain("No handshake");
  });
});
