import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { connectionIn, connectionListIn } from "./organization-items.js";

describe("connectionIn and connectionListIn", () => {
  const scope = { spaceId: "space-1", userId: "user-1" };

  it("includes both account-scoped (spaceId: null) and legacy Space-scoped personal rows in connectionIn", () => {
    const where = connectionIn(scope);
    expect(where.OR).toEqual(
      expect.arrayContaining([
        { spaceId: null, userId: "user-1" },
        { spaceId: "space-1", userId: "user-1" },
      ]),
    );
    expect(where.OR).toHaveLength(3);
  });

  it("returns account-scoped, legacy Space-scoped, and organization rows in connectionListIn", async () => {
    const db = {
      space: {
        findFirst: vi.fn().mockResolvedValue({
          organizationId: "org-1",
          organization: { allowPersonalPlugins: true, members: [{ id: "member-1" }] },
        }),
      },
    } as unknown as Pick<PrismaClient, "space">;

    await expect(connectionListIn(db, scope)).resolves.toEqual({
      OR: [
        { spaceId: null, userId: "user-1" },
        { spaceId: "space-1", userId: "user-1" },
        { organizationId: "org-1" },
      ],
    });
  });

  it("omits organization branch in connectionListIn for guests or non-shared spaces", async () => {
    const db = {
      space: {
        findFirst: vi.fn().mockResolvedValue({
          organizationId: "org-1",
          organization: { allowPersonalPlugins: false, members: [] },
        }),
      },
    } as unknown as Pick<PrismaClient, "space">;

    await expect(connectionListIn(db, scope)).resolves.toEqual({
      OR: [
        { spaceId: null, userId: "user-1" },
        { spaceId: "space-1", userId: "user-1" },
      ],
    });
  });
});
