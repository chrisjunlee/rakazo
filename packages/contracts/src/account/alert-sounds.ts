import * as z from "zod";

/** Alert cues the Sounds page can turn off. `notifications` is the account column, not this map. */
const ALERT_CUES = [
  "notifications",
  "vpn-on",
  "vpn-off",
  "lock-on",
  "lock-off",
  "error",
  "test-ok",
  "test-fail",
  "incoming-ring",
  "ringback",
  "live-away",
  "live-back",
  "call-sounds",
  "wait-sound",
  "call-greeting",
] as const;

export type AlertCue = (typeof ALERT_CUES)[number];

const ALERT_CUE_SET: ReadonlySet<string> = new Set(ALERT_CUES);

function isAlertCue(value: string): value is AlertCue {
  return ALERT_CUE_SET.has(value);
}

/** Stored per-cue overrides. Unknown keys are dropped. Notifications are not stored here. */
export const SoundCuesSchema = z.record(z.string(), z.boolean());

export type AlertSoundPreference = {
  muted?: boolean;
  /** The `notificationSounds` column. Omitted means that cue stays off. */
  notificationSounds?: boolean | null;
  cues?: Partial<Record<string, boolean>> | null;
};

/** Global mute wins. Notifications default off. Every other cue defaults on. */
export function alertCueEnabled(
  pref: AlertSoundPreference | null | undefined,
  cue: AlertCue,
): boolean {
  if (pref?.muted === true) return false;
  const explicit = pref?.cues?.[cue];
  if (typeof explicit === "boolean") return explicit;
  if (cue === "notifications") return pref?.notificationSounds === true;
  return true;
}

export function alertSoundsMuted(pref: AlertSoundPreference | null | undefined): boolean {
  return pref?.muted === true;
}

/** Browser notifications stay silent unless the notification cue is on and mute is off. */
export function browserNotificationSilent(pref: AlertSoundPreference | null | undefined): boolean {
  return !alertCueEnabled(pref, "notifications");
}

/**
 * Desktop alert sound stays off unless that cue is explicitly on, mute is off, and the alert
 * needs attention. Completions stay silent.
 */
export function desktopAlertSilent(
  pref: AlertSoundPreference | null | undefined,
  needsAttention: boolean,
): boolean {
  return !needsAttention || browserNotificationSilent(pref);
}

export function alertSoundsFromPreferences(
  chat:
    | {
        soundsMuted?: boolean | null;
        notificationSounds?: boolean | null;
        soundCues?: unknown;
      }
    | null
    | undefined,
): AlertSoundPreference {
  return {
    muted: chat?.soundsMuted === true,
    notificationSounds: chat?.notificationSounds,
    cues: soundCueOverrides(chat?.soundCues),
  };
}

/** Keep explicit cue overrides and apply `patch` on top. Notifications stay on their column. */
export function mergeSoundCues(
  current: unknown,
  patch: Record<string, boolean>,
): Record<string, boolean> {
  const merged = soundCueOverrides(current);
  for (const [key, value] of Object.entries(patch)) {
    if (key !== "notifications" && isAlertCue(key)) merged[key] = value;
  }
  return merged;
}

function soundCueOverrides(value: unknown): Partial<Record<AlertCue, boolean>> {
  const cues: Partial<Record<AlertCue, boolean>> = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return cues;
  for (const [key, entry] of Object.entries(value)) {
    if (key === "notifications" || !isAlertCue(key) || typeof entry !== "boolean") continue;
    cues[key] = entry;
  }
  return cues;
}
