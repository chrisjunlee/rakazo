import { bestEffort } from "@rakazo/logging/best-effort";
import { webAlertCueEnabled } from "./sounds/alert-sound-preference";

export type VpnSoundKind =
  | "vpn-on"
  | "vpn-off"
  | "lock-on"
  | "lock-off"
  | "error"
  | "test-ok"
  | "test-fail";

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const webkitWindow: Window & { webkitAudioContext?: typeof AudioContext } = window;
  const Ctor = window.AudioContext ?? webkitWindow.webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedAudioCtx || sharedAudioCtx.state === "closed") {
    sharedAudioCtx = new Ctor();
  }
  return sharedAudioCtx;
}

/** Call synchronously inside a click handler so the AudioContext stays unlocked after async RPCs. */
export function primeVpnAudio(): void {
  const ctx = getAudioContext();
  if (ctx && ctx.state === "suspended") {
    void bestEffort("resume audio", ctx.resume());
  }
}

interface ToneStep {
  freq: number;
  delay: number;
  duration: number;
  gain: number;
  type?: OscillatorType;
}

function scheduleChime(ctx: AudioContext, steps: readonly ToneStep[], cutoffHz: number): void {
  const now = ctx.currentTime;
  const masterFilter = ctx.createBiquadFilter();
  masterFilter.type = "lowpass";
  masterFilter.frequency.setValueAtTime(cutoffHz, now);
  masterFilter.Q.setValueAtTime(0.7, now);
  masterFilter.connect(ctx.destination);

  for (const step of steps) {
    const start = now + step.delay;
    const stop = start + step.duration;
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = step.type ?? "sine";
    osc.frequency.setValueAtTime(step.freq, start);

    env.gain.setValueAtTime(0.0001, start);
    env.gain.linearRampToValueAtTime(step.gain, start + 0.012);
    env.gain.exponentialRampToValueAtTime(0.0001, stop);

    osc.connect(env);
    env.connect(masterFilter);
    osc.start(start);
    osc.stop(stop + 0.02);
  }
}

/**
 * Plays a crystalline chime for VPN and Kill Switch state transitions.
 */
export function playVpnSound(kind: VpnSoundKind): void {
  if (!webAlertCueEnabled(kind)) return;
  playVpnChime(kind);
}

/** Plays the chime even when the cue is off, for the Sounds page. */
export function previewVpnSound(kind: VpnSoundKind): void {
  playVpnChime(kind);
}

function playVpnChime(kind: VpnSoundKind): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  if (ctx.state === "suspended") {
    void bestEffort("resume audio", ctx.resume());
  }

  switch (kind) {
    case "vpn-on":
      scheduleChime(
        ctx,
        [
          { freq: 293.66, delay: 0, duration: 0.24, gain: 0.06, type: "triangle" },
          { freq: 587.33, delay: 0, duration: 0.2, gain: 0.11, type: "sine" },
          { freq: 880.0, delay: 0.075, duration: 0.3, gain: 0.12, type: "sine" },
        ],
        2400,
      );
      break;
    case "vpn-off":
      scheduleChime(
        ctx,
        [
          { freq: 739.99, delay: 0, duration: 0.18, gain: 0.095, type: "sine" },
          { freq: 493.88, delay: 0.08, duration: 0.26, gain: 0.105, type: "sine" },
          { freq: 246.94, delay: 0.08, duration: 0.24, gain: 0.045, type: "triangle" },
        ],
        1900,
      );
      break;
    case "lock-on":
      scheduleChime(
        ctx,
        [
          { freq: 329.63, delay: 0, duration: 0.11, gain: 0.09, type: "triangle" },
          { freq: 493.88, delay: 0.06, duration: 0.22, gain: 0.1, type: "sine" },
          { freq: 659.25, delay: 0.06, duration: 0.24, gain: 0.075, type: "sine" },
        ],
        2100,
      );
      break;
    case "lock-off":
      scheduleChime(
        ctx,
        [
          { freq: 493.88, delay: 0, duration: 0.14, gain: 0.08, type: "sine" },
          { freq: 329.63, delay: 0.065, duration: 0.2, gain: 0.085, type: "triangle" },
        ],
        1600,
      );
      break;
    case "test-ok":
      scheduleChime(
        ctx,
        [
          { freq: 110.0, delay: 0, duration: 0.09, gain: 0.11, type: "square" },
          { freq: 164.81, delay: 0.1, duration: 0.09, gain: 0.1, type: "square" },
          { freq: 659.25, delay: 0.2, duration: 0.42, gain: 0.05, type: "sine" },
          { freq: 82.41, delay: 0.2, duration: 0.36, gain: 0.07, type: "triangle" },
        ],
        1300,
      );
      break;
    case "test-fail":
      scheduleChime(
        ctx,
        [
          { freq: 98.0, delay: 0, duration: 0.16, gain: 0.1, type: "sawtooth" },
          { freq: 103.83, delay: 0, duration: 0.16, gain: 0.07, type: "sawtooth" },
          { freq: 73.42, delay: 0.19, duration: 0.34, gain: 0.11, type: "sawtooth" },
          { freq: 77.78, delay: 0.19, duration: 0.34, gain: 0.07, type: "square" },
        ],
        700,
      );
      break;
    case "error":
      scheduleChime(
        ctx,
        [
          { freq: 440.0, delay: 0, duration: 0.14, gain: 0.09, type: "triangle" },
          { freq: 311.13, delay: 0.11, duration: 0.24, gain: 0.1, type: "triangle" },
        ],
        1400,
      );
      break;
  }
}
