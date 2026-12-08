import type { Hono } from "hono";
import type { AppEnv } from "../env.js";
import type { VoiceNoteDeps } from "../voice-notes.js";
import { createVoiceNotes, mountVoiceNoteRoutes } from "../voice-notes.js";
import { sttFallbackFromEnv } from "./stt-fallback.js";

/** Wires voice notes up with the deployment's speech server, when it runs one, and starts them. */
export function mountVoiceNotes(
  app: Hono,
  deps: Omit<VoiceNoteDeps, "env">,
  appEnv: AppEnv,
  authenticate: Parameters<typeof mountVoiceNoteRoutes>[3],
) {
  const { dataDir, mcpAllowPrivateEndpoint, maxAttachmentsPerMessage, sttFallback } = appEnv;
  const voiceNoteDeps: VoiceNoteDeps = {
    ...deps,
    env: {
      dataDir,
      mcpAllowPrivateEndpoint,
      maxAttachmentsPerMessage,
      sttFallback: sttFallback ?? sttFallbackFromEnv(),
    },
  };
  const voiceNotes = createVoiceNotes(voiceNoteDeps);
  mountVoiceNoteRoutes(app, voiceNoteDeps, voiceNotes, authenticate, appEnv);
  voiceNotes.start();
  return voiceNotes;
}
