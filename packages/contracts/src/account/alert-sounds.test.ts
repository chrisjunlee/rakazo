import { describe, expect, it } from "vitest";
import {
  alertCueEnabled,
  alertSoundsFromPreferences,
  browserNotificationSilent,
  desktopAlertSilent,
  mergeSoundCues,
} from "./alert-sounds.js";

describe("alertCueEnabled", () => {
  it("defaults notifications off and every other cue on", () => {
    expect(alertCueEnabled({}, "notifications")).toBe(false);
    expect(alertCueEnabled({}, "error")).toBe(true);
    expect(alertCueEnabled({}, "call-sounds")).toBe(true);
    expect(alertCueEnabled({}, "wait-sound")).toBe(true);
    expect(alertCueEnabled({}, "call-greeting")).toBe(true);
  });

  it("lets a cue that is off stay silent while mute is off", () => {
    expect(alertCueEnabled({ cues: { error: false } }, "error")).toBe(false);
    expect(alertCueEnabled({ notificationSounds: false }, "notifications")).toBe(false);
  });

  it("lets global mute win over a cue that is on", () => {
    const pref = {
      muted: true,
      notificationSounds: true,
      cues: { error: true, "call-sounds": true },
    };
    expect(alertCueEnabled(pref, "notifications")).toBe(false);
    expect(alertCueEnabled(pref, "error")).toBe(false);
    expect(alertCueEnabled(pref, "call-sounds")).toBe(false);
    expect(browserNotificationSilent(pref)).toBe(true);
    expect(desktopAlertSilent(pref, true)).toBe(true);
  });

  it("keeps browser notifications silent unless that cue is on", () => {
    expect(browserNotificationSilent({})).toBe(true);
    expect(browserNotificationSilent({ notificationSounds: true })).toBe(false);
  });

  it("keeps desktop alerts silent unless notification sound is explicitly enabled", () => {
    expect(desktopAlertSilent({}, true)).toBe(true);
    expect(desktopAlertSilent({ notificationSounds: true }, false)).toBe(true);
    expect(desktopAlertSilent({ notificationSounds: true }, true)).toBe(false);
  });
});

describe("mergeSoundCues", () => {
  it("keeps other cues when one cue is patched and ignores the notification column", () => {
    expect(
      mergeSoundCues({ "call-sounds": false, notifications: true }, { "wait-sound": false }),
    ).toEqual({
      "call-sounds": false,
      "wait-sound": false,
    });
  });
});

describe("alertSoundsFromPreferences", () => {
  it("reads the account columns", () => {
    expect(
      alertSoundsFromPreferences({
        soundsMuted: true,
        notificationSounds: true,
        soundCues: { error: false, notifications: true, leftover: true },
      }),
    ).toEqual({
      muted: true,
      notificationSounds: true,
      cues: { error: false },
    });
  });
});
