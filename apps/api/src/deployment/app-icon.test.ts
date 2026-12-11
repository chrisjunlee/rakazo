import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it } from "vitest";
import { savedAppIcon } from "./app-icon.js";

function prismaSaying(appIcon: string | null | undefined) {
  return {
    deploymentSettings: {
      findUnique: async () => (appIcon === undefined ? null : { appIcon }),
    },
  } as unknown as PrismaClient;
}

describe("deployment app icon", () => {
  it("answers the icon an admin saved", async () => {
    await expect(savedAppIcon(prismaSaying("sunglasses"))).resolves.toBe("sunglasses");
  });

  it("treats a missing row as no choice, which lets the address pick", async () => {
    await expect(savedAppIcon(prismaSaying(undefined))).resolves.toBeNull();
    await expect(savedAppIcon(prismaSaying(null))).resolves.toBeNull();
  });

  it("ignores a stored name this release does not ship", async () => {
    // A downgrade, or an icon removed since it was saved, must not break every install.
    await expect(savedAppIcon(prismaSaying("pith-helmet"))).resolves.toBeNull();
  });
});
