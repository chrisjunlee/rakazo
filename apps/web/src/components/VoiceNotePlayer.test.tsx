// @vitest-environment jsdom

import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VOICE_NOTE_BARS } from "../lib/voice-note";

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  create: vi.fn(),
  revoke: vi.fn(),
  decodeAudioData: vi.fn(),
  offlineContextConstructions: 0,
}));

vi.mock("../lib/pages/artifact-open", () => ({
  fetchArtifactBytes: mocks.fetch,
}));

import { VoiceNotePlayer } from "./VoiceNotePlayer";

class FakeOfflineAudioContext {
  constructor() {
    mocks.offlineContextConstructions += 1;
  }
  decodeAudioData = mocks.decodeAudioData;
}

describe("VoiceNotePlayer", () => {
  let root: Root | undefined;
  let container: HTMLDivElement;
  let activeAudio: HTMLAudioElement | null = null;
  const playSpies: Array<{ el: HTMLAudioElement; pause: ReturnType<typeof vi.fn> }> = [];

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal(
      "URL",
      class extends URL {
        static override createObjectURL = mocks.create;
        static override revokeObjectURL = mocks.revoke;
      },
    );
    vi.stubGlobal("OfflineAudioContext", FakeOfflineAudioContext);
    vi.stubGlobal("AudioContext", class {});
    mocks.fetch.mockReset().mockResolvedValue(new Uint8Array([1, 2, 3, 4]));
    mocks.create.mockReset().mockReturnValue("blob:voice-1");
    mocks.revoke.mockReset();
    mocks.offlineContextConstructions = 0;
    const samples = new Float32Array(800);
    for (let i = 0; i < samples.length; i += 1) {
      samples[i] = ((i % 40) / 40) * (i < 400 ? 0.2 : 0.9);
    }
    mocks.decodeAudioData.mockReset().mockResolvedValue({
      duration: 24,
      getChannelData: () => samples,
    });

    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async function (
      this: HTMLMediaElement,
    ) {
      activeAudio = this;
      Object.defineProperty(this, "paused", { configurable: true, value: false });
      this.dispatchEvent(new Event("play"));
    });
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (
      this: HTMLMediaElement,
    ) {
      Object.defineProperty(this, "paused", { configurable: true, value: true });
      this.dispatchEvent(new Event("pause"));
    });

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    if (root) await act(async () => root?.unmount());
    container.remove();
    playSpies.length = 0;
    activeAudio = null;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("decodes waveform peaks via a shared AudioContext and renders 40 bars", async () => {
    await act(async () =>
      root?.render(
        <VoiceNotePlayer
          target={{ botId: "bot-1" }}
          artifactId="vn-1"
          name="Voice note.m4a"
          mimeType="audio/mp4"
          size={1024}
          fromUser
          onDownload={async () => {}}
        />,
      ),
    );
    // Allow decodeAudioData microtasks to settle.
    await act(async () => {});

    const pill = container.querySelector('[data-testid="voice-note"]')!;
    expect(pill.getAttribute("data-from-user")).toBe("true");
    const slider = container.querySelector('[role="slider"]')!;
    expect(slider.querySelectorAll("span")).toHaveLength(VOICE_NOTE_BARS);
    expect(container.textContent).toContain("0:24");
    expect(mocks.offlineContextConstructions).toBe(1);
  });

  it("toggles 1x -> 1.5x -> 2x -> 1x playback speed and persists across players", async () => {
    await act(async () =>
      root?.render(
        <>
          <VoiceNotePlayer
            target={{ botId: "bot-1" }}
            artifactId="vn-a"
            name="a.m4a"
            mimeType="audio/mp4"
            size={100}
            onDownload={async () => {}}
          />
          <VoiceNotePlayer
            target={{ botId: "bot-1" }}
            artifactId="vn-b"
            name="b.m4a"
            mimeType="audio/mp4"
            size={100}
            onDownload={async () => {}}
          />
        </>,
      ),
    );
    await act(async () => {});

    const playButtons = container.querySelectorAll<HTMLButtonElement>(
      'button[aria-label="Play voice note"]',
    );
    await act(async () => playButtons[0]!.click());

    const speedBtn = () =>
      container.querySelector<HTMLButtonElement>('button[aria-label^="Playback speed"]')!;
    expect(speedBtn().textContent).toBe("1×");

    await act(async () => speedBtn().click());
    expect(speedBtn().textContent).toBe("1.5×");
    expect(activeAudio?.playbackRate).toBe(1.5);

    await act(async () => speedBtn().click());
    expect(speedBtn().textContent).toBe("2×");
    expect(activeAudio?.playbackRate).toBe(2);

    // Playing the second note pauses the first and inherits the shared 2x speed.
    await act(async () => playButtons[1]!.click());
    const audios = container.querySelectorAll("audio");
    expect(audios[0]!.paused).toBe(true);
    expect(audios[1]!.paused).toBe(false);
    expect(audios[1]!.playbackRate).toBe(2);

    // Cycle back to 1x so sharedSpeed is clean for subsequent tests.
    const secondSpeed = container.querySelectorAll<HTMLButtonElement>(
      'button[aria-label^="Playback speed"]',
    )[1]!;
    await act(async () => secondSpeed.click());
    expect(secondSpeed.textContent).toBe("1×");
  });

  it("seeks via waveform pointer and keyboard arrows", async () => {
    await act(async () =>
      root?.render(
        <VoiceNotePlayer
          target={{ botId: "bot-1" }}
          artifactId="vn-seek"
          name="seek.m4a"
          mimeType="audio/mp4"
          size={100}
          onDownload={async () => {}}
        />,
      ),
    );
    await act(async () => {});

    const slider = container.querySelector<HTMLDivElement>('[role="slider"]')!;
    slider.setPointerCapture = vi.fn();
    vi.spyOn(slider, "getBoundingClientRect").mockReturnValue({
      left: 0,
      width: 100,
      top: 0,
      right: 100,
      bottom: 12,
      height: 12,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    await act(async () => {
      slider.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, clientX: 50, buttons: 1 }),
      );
    });
    const audio = container.querySelector("audio")!;
    expect(audio.currentTime).toBeCloseTo(12, 1);
    expect(container.textContent).toContain("0:12 / 0:24");

    await act(async () => {
      slider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(audio.currentTime).toBeCloseTo(17, 1);

    await act(async () => {
      slider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    });
    expect(audio.currentTime).toBeCloseTo(12, 1);
  });

  it("shows Audio expired when the server reports NOT_FOUND", async () => {
    mocks.fetch.mockRejectedValueOnce(Object.assign(new Error("gone"), { code: "NOT_FOUND" }));
    await act(async () =>
      root?.render(
        <VoiceNotePlayer
          target={{ botId: "bot-1" }}
          artifactId="vn-expired"
          name="old.m4a"
          mimeType="audio/mp4"
          size={100}
          onDownload={async () => {}}
        />,
      ),
    );
    expect(container.textContent).toContain("Audio expired");
  });
});
