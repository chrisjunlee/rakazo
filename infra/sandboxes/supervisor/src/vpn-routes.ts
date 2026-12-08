import { bestEffort, getLogger } from "@rakazo/logging";
import type { Context, Hono } from "hono";
import { z } from "zod";
import { computerControlEndpoint, controlEnsureGeo } from "./computer-control.js";
import { computerDnsMatches, containerNameFor } from "./computer-spec.js";
import { computerDns, computerEgressSetting, docker } from "./context.js";
import { computerEgressMode, ensureComputerEgress } from "./egress.js";
import { hasPublicIpv4Dns, syncRunningContainersGeoFromStatus } from "./vpn-boot.js";
import type { VpnGeoInput } from "./vpn-geo.js";
import { syncContainerGeoProfile } from "./vpn-geo.js";
import {
  addHostVpnProfile,
  clearHostVpnCooldown,
  fetchHostVpnStatus,
  HostVpnError,
  openHostVpnEventStream,
  reconcileHomeVpnPolicies,
  removeHostVpnProfile,
  rotateHomeVpnPolicy,
  setHomeVpnPolicy,
  testHostVpnProfile,
} from "./vpn-manager.js";
import { getVpnSetupDiagnostics, setupHostVpn, syncActiveVpnRuntime } from "./vpn-setup.js";

const vpnProfileId = /^[a-z0-9_-]{1,64}$/;
const vpnOwner = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

async function jsonBody(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

function hostVpnFailure(c: Context, error: unknown, what: string) {
  if (error instanceof HostVpnError && error.status >= 400 && error.status < 500) {
    return c.json({ error: error.message }, error.status === 409 ? 409 : 400);
  }
  getLogger().error(`vpn ${what} failed`, error);
  return c.json({ error: error instanceof Error ? error.message : `vpn ${what} failed` }, 502);
}

async function vpnStatusPayload() {
  await syncActiveVpnRuntime();
  const [hostStatus, setup] = await Promise.all([fetchHostVpnStatus(), getVpnSetupDiagnostics()]);
  return {
    ...hostStatus,
    killSwitchAvailable: hasPublicIpv4Dns(computerDns),
    setup,
  };
}

/**
 * Verify that an already-running bot container has matching public IPv4 `HostConfig.Dns`
 * so enabling a VPN lock does not leave Docker's host-namespace DNS resolver active.
 */
async function runningContainerDnsMismatch(homeKey: string): Promise<string | null> {
  const name = containerNameFor(homeKey);
  try {
    const info = await docker.getContainer(name).inspect();
    if (!info.State?.Running) return null;
    const containerDns = info.HostConfig?.Dns;
    if (!hasPublicIpv4Dns(containerDns) || !computerDnsMatches(containerDns, computerDns)) {
      return "Running bot computer was started without matching public IPv4 DNS isolation. Stop and restart the computer so SANDBOX_COMPUTER_DNS applies without DNS leaks.";
    }
    return null;
  } catch {
    return null;
  }
}

export function registerVpnRoutes(app: Hono): void {
  app.get("/vpn/status", async (c) => {
    try {
      return c.json(await vpnStatusPayload());
    } catch (error) {
      getLogger().error("vpn status lookup failed", error);
      return c.json({ error: error instanceof Error ? error.message : "vpn status failed" }, 502);
    }
  });

  app.get("/vpn/events", async (c) => {
    const abort = new AbortController();
    const reqSignal = c.req.raw.signal;
    const onAbort = () => abort.abort();
    reqSignal.addEventListener("abort", onAbort, { once: true });

    let upstream: Awaited<ReturnType<typeof openHostVpnEventStream>>;
    try {
      upstream = await openHostVpnEventStream(abort.signal);
    } catch (error) {
      reqSignal.removeEventListener("abort", onAbort);
      getLogger().warn("vpn event stream unavailable", { error: String(error) });
      return c.json({ error: "VPN event stream unavailable" }, 503);
    }
    if (!upstream) {
      reqSignal.removeEventListener("abort", onAbort);
      return c.json({ error: "VPN manager not running" }, 503);
    }

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let buffer = "";
        const close = () => {
          reqSignal.removeEventListener("abort", onAbort);
          upstream?.destroy();
          try {
            controller.close();
          } catch {
            // Stream already closed by client disconnect.
          }
        };
        upstream.on("data", (chunk: Buffer | string) => {
          buffer += typeof chunk === "string" ? chunk : chunk.toString("utf-8");
          let nl = buffer.indexOf("\n");
          while (nl !== -1) {
            const line = buffer.slice(0, nl).trim();
            buffer = buffer.slice(nl + 1);
            if (line) {
              try {
                controller.enqueue(encoder.encode(`data: ${line}\n\n`));
              } catch {
                close();
                return;
              }
            }
            nl = buffer.indexOf("\n");
          }
        });
        upstream.on("end", close);
        upstream.on("error", close);
        reqSignal.addEventListener("abort", close, { once: true });
      },
      cancel() {
        abort.abort();
        upstream?.destroy();
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
        connection: "keep-alive",
      },
    });
  });

  app.post("/vpn/setup", async (c) => {
    try {
      await setupHostVpn();
      return c.json(await vpnStatusPayload());
    } catch (error) {
      getLogger().error("vpn setup check failed", error);
      return c.json({ error: error instanceof Error ? error.message : "vpn setup failed" }, 502);
    }
  });

  app.post("/vpn/profiles", async (c) => {
    const body = z
      .object({ name: z.string().max(200), config: z.string().min(1).max(8192), owner: vpnOwner })
      .safeParse(await jsonBody(c));
    if (!body.success) return c.json({ error: "invalid VPN profile payload" }, 400);
    try {
      return c.json(await addHostVpnProfile(body.data), 201);
    } catch (error) {
      return hostVpnFailure(c, error, "profile upload");
    }
  });

  app.delete("/vpn/profiles/:id", async (c) => {
    const id = c.req.param("id");
    const body = z.object({ owner: vpnOwner }).safeParse(await jsonBody(c));
    if (!vpnProfileId.test(id) || !body.success)
      return c.json({ error: "invalid VPN profile" }, 400);
    try {
      await removeHostVpnProfile(id, body.data.owner);
      return c.json({ ok: true });
    } catch (error) {
      return hostVpnFailure(c, error, "profile removal");
    }
  });

  app.post("/vpn/profiles/:id/test", async (c) => {
    const id = c.req.param("id");
    if (!vpnProfileId.test(id)) return c.json({ error: "invalid VPN profile" }, 400);
    try {
      return c.json(await testHostVpnProfile(id));
    } catch (error) {
      return hostVpnFailure(c, error, "profile test");
    }
  });

  app.post("/vpn/profiles/:id/clear-cooldown", async (c) => {
    const id = c.req.param("id");
    if (!vpnProfileId.test(id)) return c.json({ error: "invalid VPN profile" }, 400);
    const parsed = z
      .object({ domain: z.string().trim().min(1).max(253).optional() })
      .safeParse((await jsonBody(c)) ?? {});
    if (!parsed.success) return c.json({ error: "invalid clear-cooldown payload" }, 400);
    try {
      return c.json(await clearHostVpnCooldown(id, parsed.data.domain));
    } catch (error) {
      return hostVpnFailure(c, error, "cooldown clear");
    }
  });

  async function syncGeoForHomeKey(homeKey: string, geo: VpnGeoInput | null) {
    const name = containerNameFor(homeKey);
    try {
      const container = docker.getContainer(name);
      const info = await container.inspect();
      if (!info.State?.Running) return;
      await syncContainerGeoProfile(container, geo);
      const endpoint = computerControlEndpoint(info);
      if (endpoint) await controlEnsureGeo(endpoint);
    } catch {
      // Container may be stopped or not yet created; next start will sync geo profile.
    }
  }

  async function resolveGeoForProfile(
    profileId: string | null,
    fallbackCountry?: string | null,
    fallbackExitIp?: string | null,
  ): Promise<VpnGeoInput | null> {
    if (!profileId) return null;
    try {
      const status = await fetchHostVpnStatus();
      const prof = status.profiles.find((p) => p.id === profileId);
      return {
        countryCode:
          (fallbackCountry && fallbackCountry !== "UN" ? fallbackCountry : prof?.countryCode) ??
          null,
        serverLabel: prof?.serverLabel ?? null,
        profileName: prof?.name ?? prof?.id ?? null,
        exitIp: fallbackExitIp ?? prof?.exitIp ?? null,
      };
    } catch {
      return fallbackCountry && fallbackCountry !== "UN"
        ? { countryCode: fallbackCountry, exitIp: fallbackExitIp ?? null }
        : null;
    }
  }

  app.put("/vpn/homes/:homeKey", async (c) => {
    const homeKey = c.req.param("homeKey");
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(homeKey)) {
      return c.json({ error: "invalid homeKey" }, 400);
    }
    const body = z
      .object({
        profile: z.string().trim().min(1).max(64).nullable(),
        locked: z.boolean(),
      })
      .safeParse(await jsonBody(c));
    if (!body.success) {
      return c.json({ error: "invalid VPN policy payload" }, 400);
    }
    if (body.data.profile !== null || body.data.locked) {
      if (computerEgressSetting === "auto") {
        await bestEffort("set up computer egress for a VPN", ensureComputerEgress());
      }
      if (computerEgressMode !== "restricted") {
        return c.json(
          { error: "VPN needs restricted computer egress (SANDBOX_COMPUTER_EGRESS)" },
          400,
        );
      }
      if (!hasPublicIpv4Dns(computerDns)) {
        return c.json(
          {
            error:
              "VPN profiles require SANDBOX_COMPUTER_DNS to include a public IPv4 server (e.g. 1.1.1.1,1.0.0.1) to prevent DNS leaks",
          },
          400,
        );
      }
      const dnsDrift = await runningContainerDnsMismatch(homeKey);
      if (dnsDrift) {
        return c.json({ error: dnsDrift }, 409);
      }
    }
    try {
      const result = await setHomeVpnPolicy(homeKey, body.data);
      const geo = body.data.profile
        ? await resolveGeoForProfile(body.data.profile, result.exitCountry, result.exitIp)
        : null;
      await bestEffort(
        "sync container geo profile after VPN change",
        syncGeoForHomeKey(homeKey, geo),
      );
      return c.json(result);
    } catch (error) {
      const message = error instanceof Error ? error.message : "vpn update failed";
      return c.json({ error: message }, /invalid|unknown|cannot lock/i.test(message) ? 400 : 502);
    }
  });

  app.post("/vpn/homes/:homeKey/rotate", async (c) => {
    const homeKey = c.req.param("homeKey");
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(homeKey)) {
      return c.json({ error: "invalid homeKey" }, 400);
    }
    const body = z
      .object({
        country: z.string().trim().length(2).optional(),
        reason: z.enum(["403", "captcha", "timeout", "burned", "collision", "manual"]).optional(),
        domain: z.string().trim().min(1).max(253).optional(),
        cooldownSec: z.number().int().min(0).max(86_400).optional(),
        owner: vpnOwner.optional(),
      })
      .safeParse((await jsonBody(c)) ?? {});
    if (!body.success) {
      return c.json({ error: "invalid VPN rotate payload" }, 400);
    }
    if (computerEgressSetting === "auto") {
      await bestEffort("set up computer egress for VPN rotation", ensureComputerEgress());
    }
    if (computerEgressMode !== "restricted") {
      return c.json(
        { error: "VPN rotation needs restricted computer egress (SANDBOX_COMPUTER_EGRESS)" },
        400,
      );
    }
    if (!hasPublicIpv4Dns(computerDns)) {
      return c.json(
        {
          error:
            "VPN rotation requires SANDBOX_COMPUTER_DNS to include a public IPv4 server (e.g. 1.1.1.1,1.0.0.1) to prevent DNS leaks",
        },
        400,
      );
    }
    const dnsDrift = await runningContainerDnsMismatch(homeKey);
    if (dnsDrift) {
      return c.json({ error: dnsDrift }, 409);
    }
    try {
      const rotated = await rotateHomeVpnPolicy(homeKey, body.data);
      const geo = await resolveGeoForProfile(
        rotated.profile,
        rotated.bridge.exitCountry || rotated.countryCode,
        rotated.bridge.exitIp,
      );
      await bestEffort(
        "sync container geo profile after VPN rotation",
        syncGeoForHomeKey(homeKey, geo),
      );
      return c.json(rotated);
    } catch (error) {
      return hostVpnFailure(c, error, "rotation");
    }
  });

  app.post("/vpn/reconcile", async (c) => {
    const body = z
      .object({
        homes: z.array(
          z.object({
            homeKey: z.string().min(1).max(64),
            profile: z.string().trim().min(1).max(64).nullable(),
            locked: z.boolean(),
          }),
        ),
      })
      .safeParse(await jsonBody(c));
    if (!body.success) {
      return c.json({ error: "invalid reconcile payload" }, 400);
    }
    try {
      const status = await reconcileHomeVpnPolicies(body.data.homes);
      if (status.supported && body.data.homes.length > 0) {
        await bestEffort(
          "sync container geo profiles after VPN reconcile",
          syncRunningContainersGeoFromStatus(
            body.data.homes.map((h) => h.homeKey),
            status,
          ),
        );
      }
      return c.json(status);
    } catch (error) {
      const message = error instanceof Error ? error.message : "vpn reconcile failed";
      return c.json({ error: message }, 502);
    }
  });
}
