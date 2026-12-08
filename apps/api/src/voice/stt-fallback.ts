import { ORPCError } from "@orpc/server";
import {
  assertAllowedOpenAiCompatibleUrl,
  createVoiceProvider,
  MAX_TRANSCRIBE_BYTES,
  OPENAI_COMPATIBLE_VOICE_PROVIDER_ID,
  openAiCompatAllowPublicHosts,
  serializeOpenAiCompatibleVoiceSecret,
} from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import { createSttModelEnsurer, transcribeWithEnsurer } from "./ensure-stt-model.js";

export type SttFallbackConfig = {
  baseUrl: string;
  model: string;
};

/**
 * Reads the deployment's shared speech-to-text server (`VOICE_NOTES_STT_URL`) from env and
 * validates it against the OpenAI-compatible URL policy so blocked metadata or link-local hosts
 * fail fast at startup rather than reaching `ensure-stt-model.ts`.
 */
export function sttFallbackFromEnv(
  source: Record<string, string | undefined> = process.env,
): SttFallbackConfig | undefined {
  const rawUrl = source.VOICE_NOTES_STT_URL?.trim();
  if (!rawUrl) return undefined;
  const host = URL.parse(rawUrl)?.hostname ?? "";
  const dotless = host.length > 0 && !host.includes(".");
  const validated = assertAllowedOpenAiCompatibleUrl(rawUrl, {
    allowPrivate: true,
    // A dotless host (e.g. `stt`) is an internal Compose service name for this deployment.
    allowPublic: dotless || openAiCompatAllowPublicHosts(source),
  });
  return {
    baseUrl: validated.href,
    model: source.VOICE_NOTES_STT_MODEL?.trim() || "whisper-1",
  };
}

let cachedSttFallback:
  | { key: string; ensurer: ReturnType<typeof createSttModelEnsurer> }
  | undefined;

export async function transcribeWithSttFallback(
  actor: Pick<Actor, "userId" | "spaceId">,
  input: {
    audio: Uint8Array;
    mimeType: string;
    language?: string;
    signal?: AbortSignal;
  },
  fallback: SttFallbackConfig,
): Promise<{ text: string }> {
  if (input.audio.byteLength === 0 || input.audio.byteLength > MAX_TRANSCRIBE_BYTES) {
    throw new ORPCError("BAD_REQUEST", { message: "That recording is empty or too large." });
  }
  const key = `${fallback.baseUrl}|${fallback.model}`;
  if (cachedSttFallback?.key !== key) {
    cachedSttFallback = { key, ensurer: createSttModelEnsurer(fallback) };
  }
  const provider = createVoiceProvider(OPENAI_COMPATIBLE_VOICE_PROVIDER_ID, {
    allowPrivateEndpoint: true,
  });
  const apiKey = serializeOpenAiCompatibleVoiceSecret(
    { baseUrl: fallback.baseUrl, sttModel: fallback.model },
    undefined,
    { allowPrivate: true },
  );
  const signal = input.signal ?? new AbortController().signal;
  const text = await transcribeWithEnsurer(
    cachedSttFallback.ensurer,
    true,
    async () => {
      const result = await provider.transcribe!(
        {
          audio: input.audio,
          mimeType: input.mimeType || "audio/webm",
          language: input.language,
          apiKey,
          signal,
        },
        {
          operationId: "voice",
          traceId: "voice",
          spaceId: actor.spaceId,
          userId: actor.userId,
          signal,
        },
      );
      return result.text;
    },
    signal,
  );
  return { text };
}
