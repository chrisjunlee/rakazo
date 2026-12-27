import { afterEach, expect, it, vi } from "vitest";
import { publishAlertSounds } from "./sounds/alert-sound-preference";
import { playVpnSound } from "./vpn-sounds";

function installAudio() {
  const started: string[] = [];
  class FakeNode {
    connect() {}
    start() {
      started.push("osc");
    }
    stop() {}
  }
  class FakeAudioParam {
    setValueAtTime() {}
    linearRampToValueAtTime() {}
    exponentialRampToValueAtTime() {}
  }
  class FakeContext {
    state = "running";
    currentTime = 0;
    destination = {};
    createOscillator() {
      return Object.assign(new FakeNode(), { type: "sine", frequency: new FakeAudioParam() });
    }
    createGain() {
      return Object.assign(new FakeNode(), { gain: new FakeAudioParam() });
    }
    createBiquadFilter() {
      return Object.assign(new FakeNode(), {
        type: "lowpass",
        frequency: new FakeAudioParam(),
        Q: new FakeAudioParam(),
      });
    }
    resume() {
      return Promise.resolve();
    }
  }
  vi.stubGlobal("AudioContext", FakeContext);
  vi.stubGlobal("window", { AudioContext: FakeContext });
  return started;
}

afterEach(() => {
  publishAlertSounds(undefined);
  vi.unstubAllGlobals();
});

it("does not play the VPN error chime when that cue is off or all sounds are muted", () => {
  const started = installAudio();
  publishAlertSounds({ cues: { error: false } });
  playVpnSound("error");
  expect(started).toEqual([]);

  publishAlertSounds({ muted: true, cues: { error: true } });
  playVpnSound("error");
  expect(started).toEqual([]);

  publishAlertSounds({ muted: false, cues: { error: true } });
  playVpnSound("error");
  expect(started.length).toBeGreaterThan(0);
});
