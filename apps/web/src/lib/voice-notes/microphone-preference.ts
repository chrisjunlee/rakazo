import { createStoredPreference } from "../preferences/stored-preference";

/** The microphone chosen in Settings for voice notes; empty means automatic. */
export const microphonePreference = createStoredPreference<string>({
  key: "rakazo.microphone",
  parse: (raw) => raw ?? "",
  serialize: (deviceId) => deviceId || null,
});

/** Whether tap-to-record voice notes are shown in the message composer. */
export const voiceNotesPreference = createStoredPreference<boolean>({
  key: "rakazo.voiceNotes",
  parse: (raw) => raw !== "off",
  serialize: (enabled) => (enabled ? "on" : "off"),
});
