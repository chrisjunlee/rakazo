// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { recoverInterruptedNotes, SLICE_MS, VoiceNoteRecorder } from "./recorder";
import type { VoiceNoteStore } from "./store";
import { failoverVoiceNoteStore, memoryVoiceNoteStore } from "./store";

class FakeMediaRecorder {
  static isTypeSupported = vi.fn((type: string) => type === "audio/webm;codecs=opus");
  static instances: FakeMediaRecorder[] = [];

  mimeType = "audio/webm;codecs=opus";
  state: "inactive" | "recording" = "inactive";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(
    readonly stream: MediaStream,
    readonly options?: MediaRecorderOptions,
  ) {
    FakeMediaRecorder.instances.push(this);
  }

  start() {
    this.state = "recording";
  }

  requestData() {
    this.ondataavailable?.({ data: new Blob(["slice"], { type: "audio/webm" }) });
  }

  stop() {
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob(["final"], { type: "audio/webm" }) });
    this.onstop?.();
  }
}

describe("VoiceNoteRecorder & recovery", () => {
  const originalMediaDevices = navigator.mediaDevices;

  afterEach(() => {
    FakeMediaRecorder.instances = [];
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: originalMediaDevices,
    });
  });

  function stubMedia() {
    const stopTrack = vi.fn();
    const stream = {
      getTracks: () => [
        { stop: stopTrack, addEventListener: vi.fn(), removeEventListener: vi.fn() },
      ],
    } as unknown as MediaStream;
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: vi.fn(async () => stream) },
    });
    vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
    return { stopTrack };
  }

  it("writes slices while recording and marks the finished note pending on send", async () => {
    const { stopTrack } = stubMedia();
    const store = memoryVoiceNoteStore();
    const recorder = new VoiceNoteRecorder(store, vi.fn());
    await recorder.start({ clientId: "note-1", spaceId: "s1", target: { botId: "b1" } });
    expect(recorder.active).toBe(true);

    const media = FakeMediaRecorder.instances[0]!;
    media.ondataavailable?.({ data: new Blob(["aaa"], { type: "audio/webm" }) });
    const queued = await recorder.finish(true);

    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(recorder.active).toBe(false);
    expect(queued?.state).toBe("pending");
    expect(queued?.chunkCount).toBe(2);
    expect(queued?.bytes).toBe(8);
    expect((await store.listChunks("note-1")).length).toBe(2);
  });

  it("deletes note and chunks when recording is discarded", async () => {
    stubMedia();
    const store = memoryVoiceNoteStore();
    const recorder = new VoiceNoteRecorder(store, vi.fn());
    await recorder.start({ clientId: "note-2", spaceId: "s1", target: { botId: "b1" } });
    FakeMediaRecorder.instances[0]!.ondataavailable?.({ data: new Blob(["aaa"]) });
    const result = await recorder.finish(false);

    expect(result).toBeNull();
    expect(await store.getNote("note-2")).toBeUndefined();
    expect(await store.listChunks("note-2")).toEqual([]);
  });

  it("recovers stale interrupted recordings and drops empty ones", async () => {
    const store = memoryVoiceNoteStore();
    const staleAt = 10_000;
    await store.putNote({
      clientId: "stale-with-audio",
      spaceId: "s1",
      target: { botId: "b1" },
      mimeType: "audio/webm",
      startedAt: staleAt,
      durationMs: 2_000,
      bytes: 0,
      chunkCount: 0,
      state: "recording",
    });
    await store.putChunk({ clientId: "stale-with-audio", index: 0, blob: new Blob(["12345"]) });

    await store.putNote({
      clientId: "stale-empty",
      spaceId: "s1",
      target: { botId: "b1" },
      mimeType: "audio/webm",
      startedAt: staleAt,
      durationMs: 0,
      bytes: 0,
      chunkCount: 0,
      state: "recording",
    });

    await store.putNote({
      clientId: "fresh-other-tab",
      spaceId: "s1",
      target: { botId: "b1" },
      mimeType: "audio/webm",
      startedAt: staleAt + SLICE_MS * 6,
      durationMs: 1_000,
      bytes: 4,
      chunkCount: 1,
      state: "recording",
    });

    await recoverInterruptedNotes(store, null, staleAt + SLICE_MS * 7);

    const recovered = await store.getNote("stale-with-audio");
    expect(recovered?.state).toBe("pending");
    expect(recovered?.chunkCount).toBe(1);
    expect(recovered?.bytes).toBe(5);
    expect(await store.getNote("stale-empty")).toBeUndefined();
    expect((await store.getNote("fresh-other-tab"))?.state).toBe("recording");
  });

  it("fails over to memory store when primary storage throws", async () => {
    const broken: VoiceNoteStore = {
      putNote: async () => {
        throw new Error("QuotaExceededError");
      },
      getNote: async () => {
        throw new Error("QuotaExceededError");
      },
      listNotes: async () => {
        throw new Error("QuotaExceededError");
      },
      deleteNote: async () => {
        throw new Error("QuotaExceededError");
      },
      putChunk: async () => {
        throw new Error("QuotaExceededError");
      },
      listChunks: async () => {
        throw new Error("QuotaExceededError");
      },
    };
    const store = failoverVoiceNoteStore(broken, memoryVoiceNoteStore());
    await store.putNote({
      clientId: "mem-1",
      spaceId: null,
      target: { groupId: "g1" },
      mimeType: "audio/webm",
      startedAt: 100,
      durationMs: 1000,
      bytes: 3,
      chunkCount: 1,
      state: "pending",
    });
    await store.putChunk({ clientId: "mem-1", index: 0, blob: new Blob(["abc"]) });
    expect((await store.getNote("mem-1"))?.clientId).toBe("mem-1");
    expect(await store.listChunks("mem-1")).toHaveLength(1);
  });
});
