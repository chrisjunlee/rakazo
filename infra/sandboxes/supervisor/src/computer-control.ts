import { readBoundedJsonResponse } from "@rakazo/core";
import type Docker from "dockerode";
import type { z } from "zod";
import {
  containerNetworkName,
  publishedLoopbackControlHostPort,
  resolveComputerControlEndpoint,
} from "./computer-spec.js";
import { controlViaLoopback } from "./context.js";
import type { computerActionSchema } from "./supervisor-logic.js";
import {
  ComputerControlUnavailableError,
  computerControlTimeoutMs,
  containerActionSteps,
  isComputerControlUnavailable,
} from "./supervisor-logic.js";

export function computerControlEndpoint(info: Docker.ContainerInspectInfo) {
  const token = info.Config.Env?.find((value) =>
    value.startsWith("RAKAZO_COMPUTER_CONTROL_TOKEN="),
  )?.slice("RAKAZO_COMPUTER_CONTROL_TOKEN=".length);
  const publishedHostPort = controlViaLoopback
    ? publishedLoopbackControlHostPort(info.NetworkSettings?.Ports)
    : undefined;
  return resolveComputerControlEndpoint({
    token,
    networkMode: containerNetworkName(info),
    networks: info.NetworkSettings?.Networks,
    publishedHostPort,
    requirePublishedHostPort: controlViaLoopback,
  });
}

function controlOriginUrl(endpointUrl: string, suffixPath: string): string {
  const base = endpointUrl.replace(/\/v1\/desktop$/, "");
  return `${base}${suffixPath}`;
}

export const MAX_COMPUTER_CONTROL_RESPONSE_BYTES = 16 * 1024 * 1024;

export async function controlDesktop(
  endpoint: { url: string; token: string },
  actions: Array<z.infer<typeof computerActionSchema>>,
  display: string,
  browserProfile: string,
  observe: boolean,
  settleMs: number,
) {
  const signal = AbortSignal.timeout(computerControlTimeoutMs(actions, settleMs));
  let response: Response;
  try {
    response = await fetch(endpoint.url, {
      method: "POST",
      // The computer can replace its listener; keep requests on the inspected
      // computer's fixed endpoint instead of following it across sandbox networks.
      redirect: "error",
      headers: {
        authorization: `Bearer ${endpoint.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        steps: containerActionSteps(actions, display, browserProfile),
        display,
        observe,
        settleMs,
      }),
      signal,
    });
  } catch (error) {
    if (isComputerControlUnavailable(error)) {
      throw new ComputerControlUnavailableError(
        error instanceof Error ? error.message : "computer control unavailable",
      );
    }
    throw error;
  }
  const payload = await readBoundedJsonResponse<{
    completed?: unknown;
    observation?: unknown;
    error?: unknown;
  }>(response, MAX_COMPUTER_CONTROL_RESPONSE_BYTES, signal);
  if (!response.ok) throw new Error(String(payload.error ?? "computer control failed"));
  if (typeof payload.completed !== "number")
    throw new Error("computer control returned no completion count");
  return {
    completed: payload.completed,
    ...(payload.observation ? { observation: payload.observation } : {}),
  };
}

/**
 * Invoke the persistent in-container CDP/page-browser endpoint on `control.py` (`POST /v1/browser`).
 * Returns `null` when the container image does not expose `/v1/browser` (404) or control is unreachable,
 * allowing the caller to fall back cleanly to `rakazo-page-browser` via docker exec.
 */
export async function controlBrowser(
  endpoint: { url: string; token: string },
  input: {
    command: string;
    payload: Record<string, unknown>;
    display: string;
    cdpPort: number;
    uploadMaxBytes?: string;
    signal?: AbortSignal;
  },
): Promise<{ code: number; result: unknown } | null> {
  const timeout = AbortSignal.timeout(25_000);
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
  let response: Response;
  try {
    response = await fetch(controlOriginUrl(endpoint.url, "/v1/browser"), {
      method: "POST",
      redirect: "error",
      headers: {
        authorization: `Bearer ${endpoint.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        command: input.command,
        payload: input.payload,
        display: input.display,
        cdpPort: input.cdpPort,
        ...(input.uploadMaxBytes !== undefined ? { uploadMaxBytes: input.uploadMaxBytes } : {}),
      }),
      signal,
    });
  } catch (error) {
    if (isComputerControlUnavailable(error)) return null;
    throw error;
  }
  if (response.status === 404) return null;
  const body = await readBoundedJsonResponse<{ code?: unknown; result?: unknown; error?: unknown }>(
    response,
    512 * 1024,
    signal,
  );
  if (!response.ok || typeof body.code !== "number") {
    throw new Error(String(body.error ?? "computer browser daemon failed"));
  }
  return { code: body.code, result: body.result };
}

/** Best-effort kick to the persistent in-container CDP daemon to apply geo-profile immediately. */
export async function controlEnsureGeo(
  endpoint: { url: string; token: string },
  cdpPort = 9222,
): Promise<void> {
  try {
    await fetch(controlOriginUrl(endpoint.url, "/v1/cdp/ensure-geo"), {
      method: "POST",
      redirect: "error",
      headers: {
        authorization: `Bearer ${endpoint.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ cdpPort }),
      signal: AbortSignal.timeout(3_000),
    });
  } catch {
    // Best-effort: older images or sleeping browsers pick up geo-profile on next launch/poll.
  }
}
