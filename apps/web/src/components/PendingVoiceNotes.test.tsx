// @vitest-environment jsdom

import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VoiceNotesSnapshot } from "../lib/voice-notes/voice-notes";

const mockState = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let snapshot: VoiceNotesSnapshot = {
    recording: null,
    queue: [],
    progress: {},
    meters: {},
    companionPreviews: {},
    online: true,
    server: [],
    finishing: [],
  };
  return {
    getSnapshot: () => snapshot,
    setSnapshot(next: Partial<VoiceNotesSnapshot>) {
      snapshot = { ...snapshot, ...next };
      for (const listener of listeners) listener();
    },
    reset() {
      snapshot = {
        recording: null,
        queue: [],
        progress: {},
        meters: {},
        companionPreviews: {},
        online: true,
        server: [],
        finishing: [],
      };
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start: vi.fn(),
    retry: vi.fn(async () => {}),
    discard: vi.fn(async () => {}),
    retryOnServer: vi.fn(async () => {}),
    deleteOnServer: vi.fn(async () => {}),
  };
});

vi.mock("../lib/voice-notes/voice-notes", () => ({
  voiceNotes: {
    subscribe: mockState.subscribe,
    getSnapshot: mockState.getSnapshot,
    start: mockState.start,
    retry: mockState.retry,
    discard: mockState.discard,
    retryOnServer: mockState.retryOnServer,
    deleteOnServer: mockState.deleteOnServer,
  },
}));

import { PendingVoiceNotes } from "./PendingVoiceNotes";

describe("PendingVoiceNotes", () => {
  let root: Root | undefined;
  let container: HTMLDivElement;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    mockState.reset();
    vi.clearAllMocks();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    if (root) await act(async () => root?.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it("shows offline waiting queue with companion text, image previews, and cancel", async () => {
    mockState.setSnapshot({
      online: false,
      companionPreviews: { "vn-1": ["blob:preview-1"] },
      queue: [
        {
          clientId: "vn-1",
          spaceId: "s1",
          target: { botId: "bot-1" },
          mimeType: "audio/webm",
          startedAt: 1000,
          durationMs: 12_000,
          bytes: 5000,
          chunkCount: 2,
          state: "pending",
          companionText: "Check this photo please",
        },
        {
          clientId: "vn-other",
          spaceId: "s1",
          target: { botId: "other-bot" },
          mimeType: "audio/webm",
          startedAt: 2000,
          durationMs: 4_000,
          bytes: 1000,
          chunkCount: 1,
          state: "pending",
        },
      ],
    });

    await act(async () => root?.render(<PendingVoiceNotes target={{ botId: "bot-1" }} />));

    const cards = container.querySelectorAll('[data-testid="pending-voice-note"]');
    expect(cards).toHaveLength(1);
    expect(cards[0]!.getAttribute("data-phase")).toBe("waiting");
    expect(container.textContent).toContain("Waiting for connection");
    expect(container.textContent).toContain("Check this photo please");
    expect(container.querySelector("img")?.getAttribute("src")).toBe("blob:preview-1");

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Cancel upload"]')?.click();
    });
    expect(mockState.discard).toHaveBeenCalledWith("vn-1");
  });

  it("renders upload meter, transcribing progress, and retry/delete for failed server notes", async () => {
    mockState.setSnapshot({
      online: true,
      queue: [
        {
          clientId: "vn-up",
          spaceId: "s1",
          target: { groupId: "group-1" },
          mimeType: "audio/webm",
          startedAt: 1000,
          durationMs: 8_000,
          bytes: 4000,
          chunkCount: 1,
          state: "uploading",
        },
      ],
      progress: { "vn-up": 0.5 },
      meters: { "vn-up": { fraction: 0.5, loaded: 2000, total: 4000, bps: 2000 } },
      server: [
        {
          clientId: "vn-tx",
          status: "transcribing",
          target: { groupId: "group-1" },
          durationMs: 65_000,
          segmentsDone: 2,
          segmentsTotal: 4,
          error: null,
        },
        {
          clientId: "vn-fail",
          status: "failed",
          target: { groupId: "group-1" },
          durationMs: 5_000,
          segmentsDone: 0,
          segmentsTotal: 1,
          error: "STT unavailable",
        },
      ],
    });

    await act(async () => root?.render(<PendingVoiceNotes target={{ groupId: "group-1" }} />));

    expect(container.textContent).toContain("Sending 50%");
    expect(container.textContent).toContain("2.0 KB/s");
    expect(container.textContent).toContain("Transcribing 2/4");
    expect(container.textContent).toContain("STT unavailable");

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Retry voice note"]')?.click();
      container.querySelector<HTMLButtonElement>('button[aria-label="Delete voice note"]')?.click();
    });
    expect(mockState.retryOnServer).toHaveBeenCalledWith("vn-fail");
    expect(mockState.deleteOnServer).toHaveBeenCalledWith("vn-fail");
  });
});
