import type { AlertCue, AlertSoundPreference } from "@rakazo/contracts";
import { alertCueEnabled, alertSoundsMuted } from "@rakazo/contracts";

let current: AlertSoundPreference = {};

/** The signed-in account's alert sounds. Playback reads this instead of a device store. */
export function publishAlertSounds(pref: AlertSoundPreference | null | undefined): void {
  current = pref ?? {};
}

export function webAlertCueEnabled(cue: AlertCue): boolean {
  return alertCueEnabled(current, cue);
}

export function webAlertSoundsMuted(): boolean {
  return alertSoundsMuted(current);
}
