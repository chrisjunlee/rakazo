import * as adapters from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { VoiceDeps } from "../calls/voice.js";
import { effectiveVoiceStatus } from "../calls/voice.js";
import { mountVoiceHttpRoutes } from "../calls/voice-http.js";
import { sttFallbackFromEnv } from "./stt-fallback.js";

const actor = {
  userId: "user-1",
  spaceId: "space-1",
  organizationId: "org-1",
  role: "owner",
} as unknown as Actor;

const originEnv = {
  webOrigin: "https://app.example.test",
  apiUrl: "https://api.example.test",
  authUrl: "https://app.example.test",
};

function emptyVoiceDeps(env?: VoiceDeps["env"]): VoiceDeps {
  return {
    prisma: {
      spaceSettingOverride: { findUnique: vi.fn(async () => null) },
      userVoiceCredential: { findFirst: vi.fn(async () => null) },
      userVoicePreference: { findFirst: vi.fn(async () => null) },
      spaceVoicePreference: { findFirst: vi.fn(async () => null) },
      spaceMember: { findUnique: vi.fn(async () => null) },
    } as unknown as VoiceDeps["prisma"],
    secrets: {} as VoiceDeps["secrets"],
    env,
  };
}

describe("sttFallbackFromEnv", () => {
  it("returns undefined when VOICE_NOTES_STT_URL is unset or blank", () => {
    expect(sttFallbackFromEnv({})).toBeUndefined();
    expect(sttFallbackFromEnv({ VOICE_NOTES_STT_URL: "   " })).toBeUndefined();
  });

  it("reads baseUrl and defaults model to whisper-1", () => {
    expect(sttFallbackFromEnv({ VOICE_NOTES_STT_URL: " http://stt:8000/v1 " })).toEqual({
      baseUrl: "http://stt:8000/v1",
      model: "whisper-1",
    });
    expect(
      sttFallbackFromEnv({
        VOICE_NOTES_STT_URL: "http://stt:8000/v1",
        VOICE_NOTES_STT_MODEL: "Systran/faster-whisper-small",
      }),
    ).toEqual({
      baseUrl: "http://stt:8000/v1",
      model: "Systran/faster-whisper-small",
    });
  });

  it("allows a dotless Compose speech host even when public hosts are disabled", () => {
    expect(
      sttFallbackFromEnv({
        VOICE_NOTES_STT_URL: "http://stt:8000/v1",
        RAKAZO_OPENAI_COMPAT_ALLOW_PUBLIC: "0",
      }),
    ).toEqual({
      baseUrl: "http://stt:8000/v1",
      model: "whisper-1",
    });
  });

  it("rejects metadata, link-local, credential-bearing, and non-HTTP URLs at startup", () => {
    for (const bad of [
      "http://169.254.169.254/v1",
      "http://[fe80::1]/v1",
      "http://metadata.google.internal/v1",
      "http://user:pass@stt:8000/v1",
      "ftp://stt:8000/v1",
    ]) {
      expect(() => sttFallbackFromEnv({ VOICE_NOTES_STT_URL: bad })).toThrow();
    }
  });
});

describe("effectiveVoiceStatus with sttFallback", () => {
  it("advertises transcribe=true when deployment sttFallback is configured without voice credentials", async () => {
    const status = await effectiveVoiceStatus(
      emptyVoiceDeps({ sttFallback: { baseUrl: "http://stt:8000/v1", model: "whisper-1" } }),
      actor,
    );
    expect(status.configured).toBe(false);
    expect(status.ready).toBe(false);
    expect(status.transcribe).toBe(true);
  });

  it("advertises transcribe=false when neither voice credentials nor sttFallback are configured", async () => {
    const status = await effectiveVoiceStatus(emptyVoiceDeps(), actor);
    expect(status.transcribe).toBe(false);
  });
});

describe("POST /api/voice/transcribe with sttFallback", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("falls back to VOICE_NOTES_STT_URL without private-host rejection when no credential is set", async () => {
    const transcribe = vi.fn().mockResolvedValue({ text: "hello from local stt" });
    const spy = vi.spyOn(adapters, "createVoiceProvider").mockReturnValue({ transcribe } as never);
    const deps = emptyVoiceDeps({
      sttFallback: { baseUrl: "http://stt:8000/v1", model: "Systran/faster-whisper-small" },
    });
    const app = new Hono();
    mountVoiceHttpRoutes(app, deps, async () => actor, originEnv);

    const response = await app.request("/api/voice/transcribe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        audioBase64: Buffer.from("fake-ogg-bytes").toString("base64"),
        mimeType: "audio/ogg",
      }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ text: "hello from local stt" });
    expect(spy).toHaveBeenCalledWith(adapters.OPENAI_COMPATIBLE_VOICE_PROVIDER_ID, {
      allowPrivateEndpoint: true,
    });
    expect(transcribe).toHaveBeenCalledTimes(1);
  });
});
