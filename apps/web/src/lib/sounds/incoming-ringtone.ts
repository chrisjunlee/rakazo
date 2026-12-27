import { bestEffort } from "@rakazo/logging/best-effort";
import { webAlertCueEnabled } from "./alert-sound-preference";

function audioContext(): AudioContext | null {
  const Context =
    globalThis.AudioContext ??
    (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Context) return null;
  try {
    return new Context();
  } catch {
    return null;
  }
}

/** One rising pair, or the repeating incoming ring. `once` plays a single pair for Preview. */
function startRingtone(once: boolean): () => void {
  const context = audioContext();
  if (!context) return () => undefined;
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  gain.gain.value = 0;
  oscillator.connect(gain);
  gain.connect(context.destination);
  const ring = () => {
    const at = context.currentTime + 0.05;
    for (const offset of [0, 0.5]) {
      oscillator.frequency.setValueAtTime(659, at + offset);
      gain.gain.setValueAtTime(0.08, at + offset);
      oscillator.frequency.setValueAtTime(784, at + offset + 0.18);
      gain.gain.setValueAtTime(0, at + offset + 0.36);
    }
  };
  ring();
  const timer = once ? undefined : setInterval(ring, 2000);
  oscillator.start();
  return () => {
    if (timer) clearInterval(timer);
    try {
      oscillator.stop();
    } catch {
      // Already stopped.
    }
    void bestEffort("close ringtone", context.close());
  };
}

/** Rings until the caller stops it. Silent when the cue is off or all alert sounds are muted. */
export function startIncomingRingtone(): () => void {
  if (!webAlertCueEnabled("incoming-ring")) return () => undefined;
  return startRingtone(false);
}

/** One ring, even when the cue is off, so the Sounds page can play it. */
export function previewIncomingRingtone(): void {
  const stop = startRingtone(true);
  setTimeout(stop, 1200);
}
