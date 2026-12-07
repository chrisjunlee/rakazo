// @vitest-environment jsdom

import type { ComputerStatus } from "@rakazo/contracts";
import { flush } from "@rakazo/core/test-async";
import { TooltipProvider } from "@rakazo/ui-web";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const statsMock = vi.hoisted(() => vi.fn());

vi.mock("../../../lib/query/rpc", () => {
  const rpc = { computer: { stats: statsMock } };
  return {
    rpc,
    rpcForSpace: () => rpc,
    createSpaceRpc: () => rpc,
    selectedSpaceId: () => null,
  };
});

import { BotUsageLine, usageReadings, usageTone } from "./bot-usage-line";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  statsMock.mockReset();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function runningComputer(botId = "bot-1", state: ComputerStatus["state"] = "running") {
  return {
    botId,
    mode: "dedicated",
    kind: "docker",
    state,
    controlHolder: "none",
    controlBotId: null,
    takeoverRequested: false,
    screenAvailable: true,
    screenWidth: 1280,
    screenHeight: 800,
    homeRevision: null,
    busyBotName: null,
    canUpdate: false,
    terminalAvailable: true,
  } satisfies ComputerStatus;
}

describe("BotUsageLine", () => {
  it("classifies usage tones by threshold", () => {
    expect(usageTone(0.3)).toBe("text-success");
    expect(usageTone(0.65)).toBe("text-warning");
    expect(usageTone(0.9)).toBe("text-destructive");
    expect(
      usageReadings({
        memoryBytes: 1.5 * 1024 ** 3,
        memoryLimitBytes: 4 * 1024 ** 3,
        cpuPercent: 72,
      }),
    ).toEqual([
      { label: "RAM", value: "1.5 GB", tone: "text-success" },
      { label: "CPU", value: "72%", tone: "text-warning" },
    ]);
  });

  it("renders RAM and CPU chips when the bot computer is running", async () => {
    statsMock.mockResolvedValue({
      memoryBytes: 2.2 * 1024 ** 3,
      memoryLimitBytes: 4 * 1024 ** 3,
      cpuPercent: 34,
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <TooltipProvider>
            <BotUsageLine botId="bot-1" computer={runningComputer("bot-1", "running")} />
          </TooltipProvider>
        </QueryClientProvider>,
      );
      await flush();
    });

    await vi.waitFor(() => {
      const el = host.querySelector('[data-testid="bot-usage"]');
      expect(el).not.toBeNull();
      expect(el?.textContent).toContain("RAM");
      expect(el?.textContent).toContain("2.2 GB");
      expect(el?.textContent).toContain("CPU");
      expect(el?.textContent).toContain("34%");
    });
  });

  it("renders nothing and does not query when the computer is stopped", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <TooltipProvider>
            <BotUsageLine botId="bot-1" computer={runningComputer("bot-1", "stopped")} />
          </TooltipProvider>
        </QueryClientProvider>,
      );
      await flush();
    });

    expect(host.querySelector('[data-testid="bot-usage"]')).toBeNull();
    expect(statsMock).not.toHaveBeenCalled();
  });
});
