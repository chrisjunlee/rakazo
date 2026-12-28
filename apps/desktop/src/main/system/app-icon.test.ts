import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { APP_ICONS } from "@rakazo/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appIconFile, createAppIconSetHandler, currentAppIcon, loadAppIcon } from "./app-icon.js";

let userData: string;

beforeEach(async () => {
  userData = await mkdtemp(path.join(tmpdir(), "rakazo-app-icon-"));
});

afterEach(async () => {
  await rm(userData, { recursive: true, force: true });
});

describe("app icon", () => {
  it("commits one window's icon before applying the next window's choice", async () => {
    await loadAppIcon(userData);
    const previous: string[] = [];
    const set = createAppIconSetHandler(userData, () => previous.push(currentAppIcon()), vi.fn());

    await Promise.all([set(null, "hyrax"), set(null, "default")]);

    expect(previous).toEqual(["default", "hyrax"]);
    expect(currentAppIcon()).toBe("default");
    expect(await loadAppIcon(userData)).toBe("default");
  });

  it("keeps the picked icon across launches", async () => {
    const apply = vi.fn();
    await expect(createAppIconSetHandler(userData, apply, vi.fn())(null, "hyrax")).resolves.toBe(
      true,
    );
    expect(apply).toHaveBeenCalledWith("hyrax");
    await expect(loadAppIcon(userData)).resolves.toBe("hyrax");
    expect(currentAppIcon()).toBe("hyrax");
  });

  it("refuses an icon the app does not ship", async () => {
    const apply = vi.fn();
    await expect(createAppIconSetHandler(userData, apply, vi.fn())(null, "../icon")).resolves.toBe(
      false,
    );
    expect(apply).not.toHaveBeenCalled();
    await expect(loadAppIcon(userData)).resolves.toBe("default");
  });

  it("keeps the last saved icon when the new one cannot be shown", async () => {
    await createAppIconSetHandler(userData, vi.fn(), vi.fn())(null, "hyrax");
    const report = vi.fn();
    const apply = vi.fn(() => {
      throw new Error("bad icon file");
    });
    await expect(createAppIconSetHandler(userData, apply, report)(null, "default")).resolves.toBe(
      false,
    );
    expect(report).toHaveBeenCalled();
    await expect(loadAppIcon(userData)).resolves.toBe("hyrax");
  });

  it("bundles every icon for each platform", () => {
    const dir = path.join(import.meta.dirname, "../../../assets/app-icons");
    for (const icon of APP_ICONS) {
      for (const platform of ["darwin", "win32"] as const) {
        expect(existsSync(appIconFile(dir, icon, platform)), `${icon} on ${platform}`).toBe(true);
      }
    }
  });
});
