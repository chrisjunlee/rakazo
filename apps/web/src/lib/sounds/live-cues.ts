import { bestEffort } from "@rakazo/logging/best-effort";

/** Falling when the connection is lost, rising when it is back. */
export const LIVE_AWAY_NOTES_HZ = [425, 320] as const;
export const LIVE_BACK_NOTES_HZ = [320, 425] as const;

const NOTE_S = 0.12;
const GAIN = 0.08;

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

/** Plays the away or back cue once. Preview ignores mute so the page can be heard. */
export function previewLiveCue(cue: "live-away" | "live-back"): void {
  const context = audioContext();
  if (!context) return;
  const notes = cue === "live-away" ? LIVE_AWAY_NOTES_HZ : LIVE_BACK_NOTES_HZ;
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  const start = context.currentTime;
  const end = start + notes.length * NOTE_S;
  notes.forEach((hz, index) => {
    oscillator.frequency.setValueAtTime(hz, start + index * NOTE_S);
  });
  gain.gain.setValueAtTime(GAIN, start);
  gain.gain.setTargetAtTime(0, end - NOTE_S / 2, NOTE_S / 8);
  oscillator.connect(gain);
  gain.connect(context.destination);
  oscillator.start(start);
  oscillator.stop(end);
  setTimeout(() => void bestEffort("close live cue", context.close()), 600);
}
