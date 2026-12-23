import { beforeEach, describe, expect, it, vi } from "vitest";

const { fetchServer, loadSessionToken } = vi.hoisted(() => ({
  fetchServer: vi.fn(),
  loadSessionToken: vi.fn(async () => "mobile-token"),
}));

vi.mock("../api/api", () => ({
  currentApiBase: () => "https://rakazo.example",
}));
vi.mock("../api/server-headers", () => ({
  fetchServer,
}));
vi.mock("../api/session", () => ({
  loadSessionToken,
}));

import {
  fetchFleetInbox,
  fetchFleetOverview,
  formatFleetCost,
  resolveFleetInboxItems,
} from "./fleet-api";

describe("fleet-api", () => {
  beforeEach(() => {
    fetchServer.mockReset();
    loadSessionToken.mockClear();
  });

  it("formats fleet cost and appends + when incomplete", () => {
    expect(formatFleetCost(0)).toBe("$0.00");
    expect(formatFleetCost(1.234)).toBe("$1.23");
    expect(formatFleetCost(1.234, false)).toBe("$1.23+");
    expect(formatFleetCost(-2, true)).toBe("$0.00");
  });

  it("fetches overview with Bearer token, tz, and optional spaceId", async () => {
    fetchServer.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        generatedAt: "2026-12-23T00:00:00.000Z",
        summary: {
          totalBots: 2,
          workingCount: 1,
          needsAttentionCount: 1,
          vpnAlertsCount: 0,
          todayCostUsd: 0.42,
        },
        bots: [],
      }),
    });

    const data = await fetchFleetOverview({ spaceId: "space-1", tz: "Asia/Manila" });
    expect(data.summary.totalBots).toBe(2);
    expect(fetchServer).toHaveBeenCalledWith(
      "https://rakazo.example/api/fleet/overview?tz=Asia%2FManila&spaceId=space-1",
      expect.objectContaining({
        method: "GET",
        headers: {
          Accept: "application/json",
          authorization: "Bearer mobile-token",
        },
      }),
      "https://rakazo.example",
    );
  });

  it("fetches inbox items and throws on non-OK status", async () => {
    fetchServer.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ items: [{ id: "a1" }] }),
    });
    expect(await fetchFleetInbox({ spaceId: "space-1" })).toEqual([{ id: "a1" }]);
    expect(fetchServer).toHaveBeenCalledWith(
      "https://rakazo.example/api/fleet/inbox?spaceId=space-1",
      expect.objectContaining({ method: "GET" }),
      "https://rakazo.example",
    );

    fetchServer.mockResolvedValueOnce({ ok: false, status: 401 });
    await expect(fetchFleetInbox()).rejects.toThrow("Fleet inbox failed (401)");
  });

  it("posts resolve items with JSON body and Bearer auth", async () => {
    fetchServer.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ resolved: 1, failed: [] }),
    });
    const res = await resolveFleetInboxItems([
      {
        kind: "approval",
        spaceId: "space-1",
        threadId: "t-1",
        runId: "r-1",
        messageId: "m-1",
        action: "approve",
      },
    ]);
    expect(res).toEqual({ resolved: 1, failed: [] });
    expect(fetchServer).toHaveBeenCalledWith(
      "https://rakazo.example/api/fleet/inbox/resolve",
      expect.objectContaining({
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          authorization: "Bearer mobile-token",
        },
        body: JSON.stringify({
          items: [
            {
              kind: "approval",
              spaceId: "space-1",
              threadId: "t-1",
              runId: "r-1",
              messageId: "m-1",
              action: "approve",
            },
          ],
        }),
      }),
      "https://rakazo.example",
    );
  });
});
