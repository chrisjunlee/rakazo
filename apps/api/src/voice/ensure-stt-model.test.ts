import { describe, expect, it, vi } from "vitest";
import {
  createSttModelEnsurer,
  isMissingSttModelError,
  transcribeWithEnsurer,
} from "./ensure-stt-model.js";

describe("createSttModelEnsurer", () => {
  it("skips download when the model is already listed", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ data: [{ id: "Systran/faster-whisper-small" }] }), {
          status: 200,
        }),
    );
    const ensurer = createSttModelEnsurer({
      baseUrl: "http://stt:8000/v1/",
      model: "Systran/faster-whisper-small",
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    await expect(ensurer.ensure()).resolves.toBe(true);
    await expect(ensurer.ensure()).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "http://stt:8000/v1/models",
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("downloads the model via POST /v1/models/<id> when missing", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [] }), { status: 200 }))
      .mockResolvedValueOnce(new Response("ok", { status: 200 }));
    const ensurer = createSttModelEnsurer({
      baseUrl: "http://stt:8000/v1",
      model: "Systran/faster-whisper-small",
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    await expect(ensurer.ensure()).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      "http://stt:8000/v1/models/Systran%2Ffaster-whisper-small",
    );
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({ method: "POST" });
  });

  it("re-downloads when forced after an on-disk cache clear", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: [{ id: "Systran/faster-whisper-small" }] }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [] }), { status: 200 }))
      .mockResolvedValueOnce(new Response("ok", { status: 200 }));
    const ensurer = createSttModelEnsurer({
      baseUrl: "http://stt:8000/v1",
      model: "Systran/faster-whisper-small",
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    await expect(ensurer.ensure()).resolves.toBe(true);
    await expect(ensurer.ensure({ force: true })).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("retries in background when the speech server is still booting", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("ECONNREFUSED"))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [] }), { status: 200 }))
      .mockResolvedValueOnce(new Response("ok", { status: 200 }));
    const ensurer = createSttModelEnsurer({
      baseUrl: "http://stt:8000/v1",
      model: "Systran/faster-whisper-small",
      fetchFn: fetchMock as unknown as typeof fetch,
      retryDelayMs: 5,
    });

    const controller = new AbortController();
    ensurer.startBackground(controller.signal);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    controller.abort();
  });

  it("recognizes Speaches missing-model errors", () => {
    expect(
      isMissingSttModelError(
        new Error(
          "transcribing failed: Model 'Systran/faster-whisper-small' is not installed locally.",
        ),
      ),
    ).toBe(true);
    expect(isMissingSttModelError(new Error("timeout"))).toBe(false);
  });

  it("forces a model re-download and retries once on a missing-model error", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: [{ id: "Systran/faster-whisper-small" }] }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [] }), { status: 200 }))
      .mockResolvedValueOnce(new Response("ok", { status: 200 }));
    const ensurer = createSttModelEnsurer({
      baseUrl: "http://stt:8000/v1",
      model: "Systran/faster-whisper-small",
      fetchFn: fetchMock as unknown as typeof fetch,
    });
    const run = vi
      .fn()
      .mockRejectedValueOnce(
        new Error(
          "transcribing failed: Model 'Systran/faster-whisper-small' is not installed locally.",
        ),
      )
      .mockResolvedValueOnce("hello world");

    const result = await transcribeWithEnsurer(ensurer, true, run, new AbortController().signal);
    expect(result).toBe("hello world");
    expect(run).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
