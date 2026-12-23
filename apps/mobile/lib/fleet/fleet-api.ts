import type {
  FleetInboxItem,
  FleetInboxResolveItem,
  FleetOverview,
} from "@rakazo/contracts";
import { currentApiBase } from "../api/api";
import { fetchServer } from "../api/server-headers";
import { loadSessionToken } from "../api/session";

export interface FleetInboxResolveResponse {
  resolved: number;
  failed: Array<{ id: string; error: string }>;
}

export function deviceTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function formatFleetCost(usd: number, complete = true): string {
  const safe = Number.isFinite(usd) && usd > 0 ? usd : 0;
  const formatted = `$${safe.toFixed(2)}`;
  return complete ? formatted : `${formatted}+`;
}

async function fleetHeaders(includeJson = false): Promise<Record<string, string>> {
  const token = await loadSessionToken();
  return {
    Accept: "application/json",
    ...(includeJson ? { "Content-Type": "application/json" } : {}),
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
}

export async function fetchFleetOverview(options: {
  spaceId?: string;
  tz?: string;
  signal?: AbortSignal;
} = {}): Promise<FleetOverview> {
  const base = currentApiBase();
  const params = new URLSearchParams();
  params.set("tz", options.tz ?? deviceTimezone());
  if (options.spaceId) params.set("spaceId", options.spaceId);
  const url = `${base}/api/fleet/overview?${params.toString()}`;
  const res = await fetchServer(
    url,
    {
      method: "GET",
      headers: await fleetHeaders(false),
      signal: options.signal,
    },
    base,
  );
  if (!res.ok) {
    throw new Error(`Fleet overview failed (${res.status})`);
  }
  return (await res.json()) as FleetOverview;
}

export async function fetchFleetInbox(options: {
  spaceId?: string;
  signal?: AbortSignal;
} = {}): Promise<FleetInboxItem[]> {
  const base = currentApiBase();
  const params = new URLSearchParams();
  if (options.spaceId) params.set("spaceId", options.spaceId);
  const qs = params.toString();
  const url = `${base}/api/fleet/inbox${qs ? `?${qs}` : ""}`;
  const res = await fetchServer(
    url,
    {
      method: "GET",
      headers: await fleetHeaders(false),
      signal: options.signal,
    },
    base,
  );
  if (!res.ok) {
    throw new Error(`Fleet inbox failed (${res.status})`);
  }
  const data = (await res.json()) as { items?: FleetInboxItem[] };
  return data.items ?? [];
}

export async function resolveFleetInboxItems(
  items: FleetInboxResolveItem[],
  signal?: AbortSignal,
): Promise<FleetInboxResolveResponse> {
  const base = currentApiBase();
  const url = `${base}/api/fleet/inbox/resolve`;
  const res = await fetchServer(
    url,
    {
      method: "POST",
      headers: await fleetHeaders(true),
      body: JSON.stringify({ items }),
      signal,
    },
    base,
  );
  if (!res.ok) {
    throw new Error(`Fleet inbox resolve failed (${res.status})`);
  }
  return (await res.json()) as FleetInboxResolveResponse;
}
