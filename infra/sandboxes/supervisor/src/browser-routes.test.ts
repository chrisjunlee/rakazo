import { Duplex, Readable, Writable } from "node:stream";
import { resolveSupervisorToken } from "@rakazo/core/node/secrets-guard";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  exec: vi.fn(),
  inspect: vi.fn(),
  stats: vi.fn(),
  stdin: [] as string[],
}));

vi.mock("dockerode", () => ({
  default: class {
    getContainer() {
      return mock;
    }
  },
}));

import { supervisorApp } from "./index.js";

function authHeaders(overrides: Record<string, string> = {}) {
  return {
    authorization: `Bearer ${resolveSupervisorToken(process.env)}`,
    "content-type": "application/json",
    "x-rakazo-bot-id": "bot-1",
    "x-rakazo-space-id": "space-1",
    "x-rakazo-screen-id": "screen-1",
    "x-rakazo-screen-lease-id": "lease:1",
    ...overrides,
  };
}

function containerInfo(labels: Record<string, string> = {}, running = true) {
  return {
    State: { Running: running },
    HostConfig: { NanoCpus: 2_000_000_000, NetworkMode: "rakazo-bot-1" },
    Config: {
      Env: ["RAKAZO_COMPUTER_CONTROL_TOKEN=ctrl-secret-token"],
      Labels: {
        "rakazo.managed": "true",
        "rakazo.botId": "bot-1",
        "rakazo.spaceId": "space-1",
        ...labels,
      },
    },
    NetworkSettings: {
      Networks: {
        "rakazo-bot-1": { IPAddress: "172.30.0.10" },
      },
    },
  };
}

beforeEach(() => {
  mock.exec.mockReset();
  mock.inspect.mockReset();
  mock.stats.mockReset();
  mock.stdin.length = 0;
  mock.inspect.mockResolvedValue(containerInfo());
  mock.exec.mockImplementation(async (options: { Cmd: string[] }) => ({
    start: async () =>
      Duplex.from({
        readable: Readable.from([
          Buffer.from(
            options.Cmd.includes("/usr/local/bin/rakazo-page-browser")
              ? JSON.stringify({ ok: true, via: "exec" })
              : "",
          ),
        ]),
        writable: new Writable({
          write(chunk, _encoding, callback) {
            mock.stdin.push(String(chunk));
            callback();
          },
        }),
      }),
    inspect: async () => ({ ExitCode: 0 }),
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("browser-routes CDP daemon fast-path & secret safety", () => {
  it("routes through the persistent in-container CDP daemon when rakazo.control.browserDaemon=1", async () => {
    mock.inspect.mockResolvedValue(containerInfo({ "rakazo.control.browserDaemon": "1" }));
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      expect(String(url)).toBe("http://172.30.0.10:7070/v1/browser");
      expect(init?.headers).toMatchObject({ authorization: "Bearer ctrl-secret-token" });
      const parsed = JSON.parse(String(init?.body));
      expect(parsed).toMatchObject({
        command: "snapshot",
        display: ":1",
        cdpPort: 9222,
      });
      return new Response(
        JSON.stringify({ code: 0, result: { ok: true, via: "cdp-daemon", elements: [] } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await supervisorApp.request("/computers/c-fast/browser", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ command: "snapshot" }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, via: "cdp-daemon", elements: [] });
    expect(fetchMock).toHaveBeenCalledOnce();
    const helperCalls = mock.exec.mock.calls.filter((call) =>
      call[0].Cmd.includes("/usr/local/bin/rakazo-page-browser"),
    );
    expect(helperCalls).toHaveLength(0);
  });

  it("falls back to docker exec when the in-container daemon returns 404", async () => {
    mock.inspect.mockResolvedValue(containerInfo({ "rakazo.control.browserDaemon": "1" }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("not found", { status: 404 })),
    );

    const res = await supervisorApp.request("/computers/c-fallback/browser", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ command: "snapshot" }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, via: "exec" });
    const helperCall = mock.exec.mock.calls.find((call) =>
      call[0].Cmd.includes("/usr/local/bin/rakazo-page-browser"),
    );
    expect(helperCall?.[0].Env).toContain("RAKAZO_BROWSER_ARGS_STDIN=1");
  });

  it("never passes saved-login secrets in argv and sends them over stdin with RAKAZO_BROWSER_ARGS_STDIN=1", async () => {
    const secretPassword = "super-secret-password-98765";
    const res = await supervisorApp.request("/computers/c-secret/browser", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({
        command: "act",
        actions: [
          {
            kind: "fill",
            ref: "e12",
            text: secretPassword,
            origin: "https://bank.example",
            field: "password",
          },
        ],
      }),
    });

    expect(res.status).toBe(200);
    const helperCall = mock.exec.mock.calls.find((call) =>
      call[0].Cmd.includes("/usr/local/bin/rakazo-page-browser"),
    );
    expect(helperCall).toBeDefined();
    expect(helperCall?.[0].Cmd.slice(-2)).toEqual(["/usr/local/bin/rakazo-page-browser", "act"]);
    expect(helperCall?.[0].Cmd.join(" ")).not.toContain(secretPassword);
    expect(helperCall?.[0].Env).toContain("RAKAZO_BROWSER_ARGS_STDIN=1");
    expect(mock.stdin.join("")).toContain(secretPassword);
  });
});

describe("GET /computers/:id/stats", () => {
  it("returns computed CPU and RAM usage for a running computer", async () => {
    mock.stats.mockResolvedValue({
      memory_stats: {
        usage: 2_000_000_000,
        limit: 4_000_000_000,
        stats: { inactive_file: 500_000_000 },
      },
      cpu_stats: {
        cpu_usage: { total_usage: 300_000_000 },
        system_cpu_usage: 1_000_000_000,
        online_cpus: 4,
      },
      precpu_stats: {
        cpu_usage: { total_usage: 100_000_000 },
        system_cpu_usage: 500_000_000,
      },
    });

    const res = await supervisorApp.request("/computers/c-stats/stats", {
      method: "GET",
      headers: authHeaders(),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      stats: {
        memoryBytes: 1_500_000_000,
        memoryLimitBytes: 4_000_000_000,
        cpuPercent: 80,
      },
    });
  });

  it("returns null stats when the container is stopped", async () => {
    mock.inspect.mockResolvedValue(containerInfo({}, false));
    const res = await supervisorApp.request("/computers/c-stopped/stats", {
      method: "GET",
      headers: authHeaders(),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ stats: null });
    expect(mock.stats).not.toHaveBeenCalled();
  });
});
