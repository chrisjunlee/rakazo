import type { IncomingMessage, ServerResponse } from "node:http";
import type { AppIcon } from "@rakazo/contracts";
import { APP_ICONS, appIconForHost, appIconSrc } from "@rakazo/contracts";
import { describe, expect, it, vi } from "vitest";
import type { AppIconSource } from "./app-icon";
import { deploymentAppIcon, instanceAppIcon } from "./app-icon";
import { MANIFEST_PATH, webManifest } from "./web-manifest";

function answer(source: AppIconSource, url = MANIFEST_PATH, host = "127.0.0.1:5173") {
  const res = { setHeader: vi.fn(), end: vi.fn() };
  const next = vi.fn();
  instanceAppIcon({ source, environment: undefined })(
    { url, method: "GET", headers: { host } } as unknown as IncomingMessage,
    res as unknown as ServerResponse,
    next,
  );
  return { res, next };
}

/** The manifest a call answered, once its source has resolved. */
async function manifest(host: string, environment?: unknown, saved: AppIcon | null = null) {
  const bodies: string[] = [];
  instanceAppIcon({ source: async () => saved, environment })(
    { url: MANIFEST_PATH, method: "GET", headers: { host } } as unknown as IncomingMessage,
    {
      setHeader: vi.fn(),
      end: (body: string) => bodies.push(body),
    } as unknown as ServerResponse,
    vi.fn(),
  );
  await vi.waitFor(() => expect(bodies).toHaveLength(1));
  return JSON.parse(bodies[0]!) as ReturnType<typeof webManifest>;
}

describe("instance app icon", () => {
  it("serves the shipped icon's files for the default choice", () => {
    expect(appIconSrc("default", 512)).toBe("/icon-512.png");
    expect(appIconSrc("sunglasses", 192)).toBe("/app-icons/sunglasses-192.png");
  });

  it("spreads addresses that share nothing over different icons", () => {
    // A tailnet instance, a local dev stack, and the public host, so no two share an icon.
    const hosts = ["rakazo.tail5d60b0.ts.net", "127.0.0.1", "localhost", "bot.example.com"];
    expect(new Set(hosts.map(appIconForHost)).size).toBeGreaterThan(1);
    expect(appIconForHost("127.0.0.1:5173")).toBe(appIconForHost("127.0.0.1"));
    expect(appIconForHost("[::1]:5173")).toBe(appIconForHost("::1"));
  });

  it("names the manifest's icons after the instance's own choice", async () => {
    const manifestOne = await manifest("127.0.0.1", undefined, "sunglasses");
    expect(manifestOne.icons.map((icon) => icon.src)).toEqual([
      "/app-icons/sunglasses-192.png",
      "/app-icons/sunglasses-512.png",
      "/app-icons/sunglasses-192.png",
      "/app-icons/sunglasses-512.png",
    ]);
    // The same choice as `maskable`, so a launcher mask never falls back to the shipped art.
    expect(manifestOne.icons.filter((icon) => icon.purpose === "maskable")).toHaveLength(2);
  });

  it("takes an operator's pinned icon over the address", async () => {
    const pinned = await manifest("127.0.0.1", "cap");
    expect(pinned.icons[0]?.src).toBe("/app-icons/cap-192.png");
    // An unknown name in the environment is ignored rather than served.
    const ignored = await manifest("127.0.0.1", "pith-helmet");
    expect(ignored.icons[0]?.src).toBe(appIconSrc(appIconForHost("127.0.0.1"), 192));
  });

  it("answers a saved choice over the environment, and the address when nothing is saved", async () => {
    const saved = await manifest("127.0.0.1", "cap", "scarf");
    expect(saved.icons[0]?.src).toBe("/app-icons/scarf-192.png");
  });

  it("leaves other requests alone", () => {
    const { res, next } = answer(async () => null, "/other", "127.0.0.1");
    expect(res.end).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalled();
  });

  it("does not fail the manifest when the API cannot answer", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("connect ECONNREFUSED");
    });
    const failures: unknown[] = [];
    const source = deploymentAppIcon("http://api:3100", (error) => failures.push(error), fetchImpl);
    await expect(source()).resolves.toBeNull();
    expect(failures).toHaveLength(1);
  });

  it("rejects an icon name the API should not have sent", async () => {
    const source = deploymentAppIcon(
      "http://api:3100",
      vi.fn(),
      async () => new Response(JSON.stringify({ icon: "pith-helmet" }), { status: 200 }),
    );
    await expect(source()).resolves.toBeNull();
  });

  it("holds the API's answer so page loads do not each ask again", async () => {
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ icon: "beanie" }), { status: 200 }),
    );
    const source = deploymentAppIcon("http://api:3100", vi.fn(), fetchImpl);
    await expect(source()).resolves.toBe("beanie");
    await expect(source()).resolves.toBe("beanie");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("covers every icon the manifest can name", () => {
    for (const icon of APP_ICONS) {
      expect(webManifest(icon).icons).toHaveLength(4);
    }
  });
});
