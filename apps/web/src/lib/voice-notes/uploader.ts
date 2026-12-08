import { isAbortError } from "@rakazo/core";
import type { LocalVoiceNote, VoiceNoteStore } from "./store";

/** Slices per upload part: two minutes of audio, well under a megabyte of Opus. */
export const SLICES_PER_PART = 24;
const RETRY_BASE_MS = 5_000;
const RETRY_MAX_MS = 5 * 60_000;

export type VoiceNoteFetch = (
  path: string,
  init: RequestInit & { spaceId: string | null },
) => Promise<Response>;

/** A refusal that sending again will not fix (the chat is gone, the note is too long). */
export class VoiceNoteRejected extends Error {}

/** The person deleted the note while it was being sent: stop, and do not write it back. */
class VoiceNoteCancelled extends Error {}

/** Throws when the device copy is gone, so a deleted note is never written back or completed. */
async function stillQueued(store: VoiceNoteStore, clientId: string): Promise<LocalVoiceNote> {
  const current = await store.getNote(clientId);
  if (!current) throw new VoiceNoteCancelled("Deleted.");
  return current;
}

export function partCount(chunkCount: number): number {
  return Math.ceil(chunkCount / SLICES_PER_PART);
}

export function retryDelayMs(attempts: number): number {
  return Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1));
}

async function check(res: Response): Promise<Response> {
  if (res.ok) return res;
  let message = `Upload failed (${res.status}).`;
  try {
    const body = (await res.json()) as { error?: unknown };
    if (typeof body.error === "string" && body.error) message = body.error;
  } catch {
    // Not JSON; the status says enough.
  }
  // Signed out or a session that lapsed: the note is fine, it goes up once signed in again.
  const retryable =
    res.status === 401 ||
    res.status === 403 ||
    res.status === 408 ||
    res.status === 429 ||
    res.status >= 500;
  throw retryable ? new Error(message) : new VoiceNoteRejected(message);
}

/**
 * Declares the note and uploads the first `parts` parts the server lacks. Every step is
 * idempotent, so an upload cut off anywhere resumes where it stopped.
 */
async function uploadParts(
  store: VoiceNoteStore,
  note: LocalVoiceNote,
  send: VoiceNoteFetch,
  parts: number,
  onSent?: (sent: number) => void | Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  const base = `/api/voice-notes/${encodeURIComponent(note.clientId)}`;
  await stillQueued(store, note.clientId);
  const declared = await check(
    await send(base, {
      method: "PUT",
      spaceId: note.spaceId,
      headers: { "content-type": "application/json" },
      signal,
      body: JSON.stringify({
        target: note.target,
        mimeType: note.mimeType,
        durationMs: Math.round(note.durationMs),
        bytes: note.bytes,
        parts,
        recordedAt: new Date(note.startedAt).toISOString(),
      }),
    }),
  );
  const { received } = (await declared.json()) as { received?: number[] };
  const have = new Set(Array.isArray(received) ? received : []);
  const chunks = await store.listChunks(note.clientId);
  let sent = [...have].filter((part) => part < parts).length;
  await onSent?.(sent);
  for (let part = 0; part < parts; part += 1) {
    if (have.has(part)) continue;
    await stillQueued(store, note.clientId);
    const slice = chunks.slice(part * SLICES_PER_PART, (part + 1) * SLICES_PER_PART);
    const body = new Blob(
      slice.map((c) => c.blob),
      { type: note.mimeType },
    );
    await check(
      await send(`${base}/parts/${part}`, {
        method: "PUT",
        spaceId: note.spaceId,
        headers: { "content-type": "application/octet-stream" },
        signal,
        body,
      }),
    );
    sent += 1;
    await onSent?.(sent);
  }
}

/** Sends a finished note: every remaining part, then asks the server to finish it. */
async function uploadNote(
  store: VoiceNoteStore,
  note: LocalVoiceNote,
  send: VoiceNoteFetch,
  onProgress?: (fraction: number) => void,
  completeBody?: () => Promise<BodyInit | undefined>,
  signal?: AbortSignal,
): Promise<void> {
  const parts = partCount(note.chunkCount);
  await uploadParts(
    store,
    note,
    send,
    parts,
    async (sent) => {
      // Re-read the row: a copy from before a delete must not bring the note back.
      if (sent > 0) {
        const current = await stillQueued(store, note.clientId);
        await store.putNote({ ...current, state: "uploading", uploadedParts: sent });
      }
      onProgress?.(sent / parts);
    },
    signal,
  );
  await stillQueued(store, note.clientId);
  const body = await completeBody?.();
  await check(
    await send(`/api/voice-notes/${encodeURIComponent(note.clientId)}/complete`, {
      method: "POST",
      spaceId: note.spaceId,
      headers: body ? { "content-type": "application/json" } : undefined,
      signal,
      body,
    }),
  );
}

/**
 * While recording: uploads every part that is already full, so the server can transcribe
 * as the note grows. Best effort only; the device copy stays the source of truth, and
 * whatever this misses (no signal in an elevator) is sent when the note is finished.
 */
export async function uploadFinishedParts(
  store: VoiceNoteStore,
  note: LocalVoiceNote,
  send: VoiceNoteFetch,
): Promise<number> {
  const parts = Math.floor(note.chunkCount / SLICES_PER_PART);
  if (parts === 0) return 0;
  await uploadParts(store, note, send, parts);
  return parts;
}

type DrainResult = { sent: string[]; failed: string[] };

/**
 * Uploads every queued note, oldest first. Notes that fail on a network or server error
 * wait with backoff; a refused note stays failed until the person retries or deletes it.
 */
export async function drainQueue(
  store: VoiceNoteStore,
  send: VoiceNoteFetch,
  options: {
    now?: () => number;
    onChange?: () => void;
    onProgress?: (clientId: string, fraction: number) => void;
    beforeUpload?: (note: LocalVoiceNote, signal?: AbortSignal) => Promise<void>;
    completeBody?: (note: LocalVoiceNote) => Promise<BodyInit | undefined>;
    signalFor?: (clientId: string) => AbortSignal | undefined;
    onDone?: (clientId: string) => void;
  } = {},
): Promise<DrainResult> {
  const now = options.now ?? Date.now;
  const result: DrainResult = { sent: [], failed: [] };
  for (const listed of await store.listNotes()) {
    // The list may be minutes old by the time this note's turn comes; the row may be gone.
    const note = await store.getNote(listed.clientId);
    if (!note) continue;
    const waiting = note.state === "pending" || note.state === "uploading";
    if (!waiting || (note.retryAt !== undefined && note.retryAt > now())) continue;
    await store.putNote({ ...note, state: "uploading", error: undefined });
    options.onChange?.();
    const signal = options.signalFor?.(note.clientId);
    try {
      await options.beforeUpload?.(note, signal);
      await uploadNote(
        store,
        note,
        send,
        (f) => options.onProgress?.(note.clientId, f),
        () => options.completeBody?.(note) ?? Promise.resolve(undefined),
        signal,
      );
      // The server has the audio now; the device copy is no longer needed.
      await store.deleteNote(note.clientId);
      result.sent.push(note.clientId);
    } catch (error) {
      // Deleted meanwhile: nothing to record, and nothing to bring back.
      if (
        error instanceof VoiceNoteCancelled ||
        isAbortError(error) ||
        !(await store.getNote(note.clientId))
      ) {
        options.onDone?.(note.clientId);
        options.onChange?.();
        continue;
      }
      const attempts = (note.attempts ?? 0) + 1;
      const rejected = error instanceof VoiceNoteRejected;
      await store.putNote({
        ...note,
        state: rejected ? "failed" : "pending",
        error: error instanceof Error ? error.message : String(error),
        attempts,
        retryAt: rejected ? undefined : now() + retryDelayMs(attempts),
      });
      result.failed.push(note.clientId);
      // Offline: the rest would fail the same way.
      if (!rejected) {
        options.onDone?.(note.clientId);
        options.onChange?.();
        break;
      }
    }
    options.onDone?.(note.clientId);
    options.onChange?.();
  }
  return result;
}
