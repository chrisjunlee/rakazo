import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Actor } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createSemaphore,
  declareProblem,
  exceedsDeclaredDuration,
  MAX_CONCURRENT_JOBS,
  MAX_OPEN_NOTES,
  partProblem,
  selectOrphanDirs,
} from "./voice-note-guards.js";
import type { createVoiceNotes, VoiceNoteDeps } from "./voice-notes.js";
import {
  MAX_NOTE_BYTES,
  MAX_NOTE_MS,
  MAX_PART_BYTES,
  mountVoiceNoteRoutes,
} from "./voice-notes.js";

const actor: Actor = {
  userId: "user-1",
  spaceId: "space-1",
  email: "user@example.test",
  isDeploymentOwner: false,
};

const originEnv = {
  webOrigin: "https://app.example.test",
  apiUrl: "https://api.example.test",
  authUrl: "https://app.example.test",
};

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

interface Row {
  id: string;
  clientId: string;
  userId: string;
  spaceId: string;
  botId: string | null;
  groupId: string | null;
  mimeType: string;
  durationMs: number;
  bytes: number;
  parts: number;
  receivedParts: number[];
  status: string;
  segmentsDone: number;
  segmentsTotal: number;
  segmentTexts: unknown;
  transcribedUntil: number;
  artifactId: string | null;
  transcript: string | null;
  error: string | null;
  recordedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

function makeFakeDeps(dataDir: string, initialRows: Row[] = []) {
  const rows = [...initialRows];
  let seq = 1;
  const prisma = {
    bot: {
      findFirst: vi.fn(async ({ where }: { where: { id: string; spaceId: string } }) =>
        where.id === "bot-1" && where.spaceId === "space-1"
          ? {
              id: "bot-1",
              spaceId: "space-1",
              name: "Bot",
              color: "blue",
              avatarSet: "default",
              thread: { id: "thread-1" },
              computer: null,
            }
          : null,
      ),
    },
    voiceNote: {
      findUnique: vi.fn(
        async ({
          where,
        }: {
          where: { id?: string; userId_clientId?: { userId: string; clientId: string } };
        }) => {
          if (where.id) return rows.find((r) => r.id === where.id) ?? null;
          if (where.userId_clientId) {
            return (
              rows.find(
                (r) =>
                  r.userId === where.userId_clientId!.userId &&
                  r.clientId === where.userId_clientId!.clientId,
              ) ?? null
            );
          }
          return null;
        },
      ),
      findMany: vi.fn(
        async ({
          where,
        }: {
          where: { userId?: string; spaceId?: string; status?: { in?: string[] } };
        }) =>
          rows.filter((r) => {
            if (where.userId && r.userId !== where.userId) return false;
            if (where.spaceId && r.spaceId !== where.spaceId) return false;
            if (where.status?.in && !where.status.in.includes(r.status)) return false;
            return true;
          }),
      ),
      count: vi.fn(
        async ({ where }: { where: { userId: string; status: string } }) =>
          rows.filter((r) => r.userId === where.userId && r.status === where.status).length,
      ),
      create: vi.fn(
        async ({
          data,
        }: {
          data: Partial<Row> & { clientId: string; userId: string; spaceId: string };
        }) => {
          const now = new Date();
          const row: Row = {
            id: `vn-${seq++}`,
            clientId: data.clientId,
            userId: data.userId,
            spaceId: data.spaceId,
            botId: data.botId ?? null,
            groupId: data.groupId ?? null,
            mimeType: data.mimeType ?? "audio/webm",
            durationMs: data.durationMs ?? 0,
            bytes: data.bytes ?? 0,
            parts: data.parts ?? 1,
            receivedParts: [],
            status: "uploading",
            segmentsDone: 0,
            segmentsTotal: 0,
            segmentTexts: null,
            transcribedUntil: 0,
            artifactId: null,
            transcript: null,
            error: null,
            recordedAt: data.recordedAt ?? null,
            createdAt: now,
            updatedAt: now,
          };
          rows.push(row);
          return row;
        },
      ),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<Row> }) => {
        const row = rows.find((r) => r.id === where.id)!;
        Object.assign(row, data, { updatedAt: new Date() });
        return row;
      }),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string; status?: string; NOT?: { receivedParts?: { has: number } } };
          data: { receivedParts?: { push: number } };
        }) => {
          const row = rows.find((r) => r.id === where.id);
          if (!row) return { count: 0 };
          if (where.status && row.status !== where.status) return { count: 0 };
          const push = data.receivedParts?.push;
          if (push !== undefined) {
            if (where.NOT?.receivedParts?.has === push && row.receivedParts.includes(push)) {
              return { count: 0 };
            }
            row.receivedParts.push(push);
          }
          return { count: 1 };
        },
      ),
      deleteMany: vi.fn(
        async ({ where }: { where: { id: string; status?: { notIn?: string[] } } }) => {
          const idx = rows.findIndex(
            (r) => r.id === where.id && !where.status?.notIn?.includes(r.status),
          );
          if (idx < 0) return { count: 0 };
          rows.splice(idx, 1);
          return { count: 1 };
        },
      ),
    },
  } as unknown as PrismaClient;

  const deps: VoiceNoteDeps = {
    prisma,
    secrets: {} as VoiceNoteDeps["secrets"],
    artifacts: {} as VoiceNoteDeps["artifacts"],
    events: {
      publishSpaceChange: vi.fn(async () => undefined),
    } as unknown as VoiceNoteDeps["events"],
    jobs: {} as VoiceNoteDeps["jobs"],
    sandbox: {} as VoiceNoteDeps["sandbox"],
    env: { dataDir },
  };
  const notes = {
    process: vi.fn(async () => undefined),
    start: vi.fn(),
    stop: vi.fn(),
  } as unknown as ReturnType<typeof createVoiceNotes>;
  return { deps, notes, rows };
}

describe("voice-note guards", () => {
  it("validates declared byte/part bounds and incoming part sizes", () => {
    expect(MAX_NOTE_MS).toBe(61 * 60_000);
    expect(MAX_NOTE_BYTES).toBe(200 * 1024 * 1024);
    expect(MAX_PART_BYTES).toBe(8 * 1024 * 1024);
    expect(declareProblem({ bytes: 3, parts: 4, maxPartBytes: MAX_PART_BYTES })).toBeTruthy();
    expect(
      declareProblem({ bytes: MAX_PART_BYTES + 1, parts: 1, maxPartBytes: MAX_PART_BYTES }),
    ).toBeTruthy();
    expect(declareProblem({ bytes: 1024, parts: 2, maxPartBytes: MAX_PART_BYTES })).toBeNull();

    expect(partProblem({ declaredBytes: 100, storedBytes: 60, incomingBytes: 41 })).toBeTruthy();
    expect(partProblem({ declaredBytes: 100, storedBytes: 60, incomingBytes: 40 })).toBeNull();
  });

  it("flags decoded audio that far exceeds declared duration", () => {
    expect(exceedsDeclaredDuration(12, 10_000)).toBe(false);
    expect(exceedsDeclaredDuration(15, 10_000)).toBe(true);
  });

  it("limits concurrent ffmpeg/transcription jobs with semaphore", async () => {
    const limited = createSemaphore(MAX_CONCURRENT_JOBS);
    let active = 0;
    let peak = 0;
    await Promise.all(
      Array.from({ length: 5 }, () =>
        limited(async () => {
          active += 1;
          peak = Math.max(peak, active);
          await new Promise((r) => setTimeout(r, 10));
          active -= 1;
        }),
      ),
    );
    expect(peak).toBe(MAX_CONCURRENT_JOBS);
  });

  it("selects only expired orphan or completed note directories", () => {
    const now = 1_000_000;
    const grace = 600_000;
    const picked = selectOrphanDirs(
      [
        { name: "vn-fresh", mtimeMs: now - 1000 },
        { name: "vn-active", mtimeMs: now - grace - 1 },
        { name: "vn-done", mtimeMs: now - grace - 1 },
        { name: "vn-orphan", mtimeMs: now - grace - 1 },
        { name: "../bad", mtimeMs: now - grace - 1 },
      ],
      [
        { id: "vn-active", status: "transcribing" },
        { id: "vn-done", status: "done" },
      ],
      now,
      grace,
    );
    expect(picked).toEqual(["vn-done", "vn-orphan"]);
  });
});

describe("voice-note HTTP routes", () => {
  it("rejects unauthenticated and cross-site cookie requests", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "voice-notes-auth-"));
    tempDirs.push(dir);
    const { deps, notes } = makeFakeDeps(dir);
    const app = new Hono();
    mountVoiceNoteRoutes(app, deps, notes, async () => null, originEnv);

    const unauth = await app.request("/api/voice-notes");
    expect(unauth.status).toBe(401);

    const crossSite = await app.request("/api/voice-notes/note-12345678", {
      method: "PUT",
      headers: {
        cookie: "session=1",
        origin: "https://evil.example.test",
        "content-type": "application/json",
      },
      body: "{}",
    });
    expect(crossSite.status).toBe(403);
  });

  it("enforces the 20-open-note cap per member", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "voice-notes-cap-"));
    tempDirs.push(dir);
    const now = new Date();
    const initial: Row[] = Array.from({ length: MAX_OPEN_NOTES }, (_, i) => ({
      id: `existing-${i}`,
      clientId: `client-existing-${i}`,
      userId: actor.userId,
      spaceId: actor.spaceId,
      botId: "bot-1",
      groupId: null,
      mimeType: "audio/webm",
      durationMs: 1000,
      bytes: 100,
      parts: 1,
      receivedParts: [],
      status: "uploading",
      segmentsDone: 0,
      segmentsTotal: 0,
      segmentTexts: null,
      transcribedUntil: 0,
      artifactId: null,
      transcript: null,
      error: null,
      recordedAt: null,
      createdAt: now,
      updatedAt: now,
    }));
    const { deps, notes } = makeFakeDeps(dir, initial);
    const app = new Hono();
    mountVoiceNoteRoutes(app, deps, notes, async () => actor, originEnv);

    const res = await app.request("/api/voice-notes/client-new-9999", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        target: { botId: "bot-1" },
        mimeType: "audio/webm",
        durationMs: 2000,
        bytes: 100,
        parts: 1,
      }),
    });
    expect(res.status).toBe(429);
  });

  it("handles chunked declare, idempotent part upload, complete, list, and delete", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "voice-notes-flow-"));
    tempDirs.push(dir);
    const { deps, notes, rows } = makeFakeDeps(dir);
    const app = new Hono();
    mountVoiceNoteRoutes(app, deps, notes, async () => actor, originEnv);

    // 1. Declare 2-part note
    const declareRes = await app.request("/api/voice-notes/client-note-12345", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        target: { botId: "bot-1" },
        mimeType: "audio/webm",
        durationMs: 5000,
        bytes: 10,
        parts: 2,
      }),
    });
    expect(declareRes.status).toBe(200);
    const declared = (await declareRes.json()) as {
      id: string;
      status: string;
      received: number[];
    };
    expect(declared).toEqual({ id: "vn-1", status: "uploading", received: [] });

    // 2. Upload part 0 (5 bytes) twice (idempotent)
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const part0 = await app.request("/api/voice-notes/client-note-12345/parts/0", {
        method: "PUT",
        body: new Uint8Array([1, 2, 3, 4, 5]),
      });
      expect(part0.status).toBe(204);
    }

    // 3. Complete before part 1 arrives -> 409 missing parts
    const earlyComplete = await app.request("/api/voice-notes/client-note-12345/complete", {
      method: "POST",
    });
    expect(earlyComplete.status).toBe(409);

    // 4. Oversized part 1 -> 413
    const tooBig = await app.request("/api/voice-notes/client-note-12345/parts/1", {
      method: "PUT",
      body: new Uint8Array([1, 2, 3, 4, 5, 6]),
    });
    expect(tooBig.status).toBe(413);

    // 5. Valid part 1 (5 bytes)
    const part1 = await app.request("/api/voice-notes/client-note-12345/parts/1", {
      method: "PUT",
      body: new Uint8Array([6, 7, 8, 9, 10]),
    });
    expect(part1.status).toBe(204);
    expect(await readFile(path.join(dir, "voice-notes", "vn-1", "1.part"))).toEqual(
      Buffer.from([6, 7, 8, 9, 10]),
    );

    // 6. Complete -> 202 queued & triggers process
    const completeRes = await app.request("/api/voice-notes/client-note-12345/complete", {
      method: "POST",
    });
    expect(completeRes.status).toBe(202);
    await expect(completeRes.json()).resolves.toEqual({ id: "vn-1", status: "queued" });
    expect(notes.process).toHaveBeenCalledWith("vn-1");

    // 7. GET lists queued note
    const listRes = await app.request("/api/voice-notes");
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as { notes: Array<{ clientId: string; status: string }> };
    expect(listed.notes).toHaveLength(1);
    expect(listed.notes[0]).toMatchObject({ clientId: "client-note-12345", status: "queued" });

    // 8. Retry when failed -> queued
    rows[0]!.status = "failed";
    rows[0]!.error = "temporary outage";
    const retryRes = await app.request("/api/voice-notes/client-note-12345/retry", {
      method: "POST",
    });
    expect(retryRes.status).toBe(204);
    expect(rows[0]!.status).toBe("queued");

    // 9. Cannot delete while sending
    rows[0]!.status = "sending";
    const delSending = await app.request("/api/voice-notes/client-note-12345", {
      method: "DELETE",
    });
    expect(delSending.status).toBe(409);

    // 10. Delete when failed removes row and folder
    rows[0]!.status = "failed";
    const delOk = await app.request("/api/voice-notes/client-note-12345", { method: "DELETE" });
    expect(delOk.status).toBe(204);
    expect(rows).toHaveLength(0);
    await expect(stat(path.join(dir, "voice-notes", "vn-1"))).rejects.toThrow();
  });
});
