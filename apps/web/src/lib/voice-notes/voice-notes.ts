import {
  deadlineSignal,
  inferAttachmentMimeType,
  isAbortError,
  isTimeoutError,
  newClientId,
} from "@rakazo/core";
import { bestEffort } from "@rakazo/logging/best-effort";
import { selectedSpaceId, withSpaceHeaders } from "../query/rpc";
import { SpeedTracker, xhrSend } from "../upload-progress";
import { recoverInterruptedNotes, VoiceNoteRecorder, voiceNotesSupported } from "./recorder";
import type { LocalVoiceNote, VoiceNoteCompanion, VoiceNoteStore, VoiceNoteTarget } from "./store";
import { failoverVoiceNoteStore, indexedDbVoiceNoteStore, memoryVoiceNoteStore } from "./store";
import type { VoiceNoteFetch } from "./uploader";
import { drainQueue, VoiceNoteRejected } from "./uploader";

/** Queued notes are tried again this often while the app is open, on top of `online`. */
const SWEEP_MS = 30_000;

export type VoiceNotesSnapshot = {
  recording: { clientId: string; startedAt: number; target: VoiceNoteTarget } | null;
  /** Notes on this device that the server does not have yet. */
  queue: LocalVoiceNote[];
  progress: Record<string, number>;
  /** Byte progress for the bar and speed under a note that is still going out. */
  meters: Record<string, { fraction: number; loaded: number; total: number; bps: number }>;
  /** Object URLs for image companions staged alongside queued voice notes. */
  companionPreviews: Record<string, string[]>;
  online: boolean;
  /** Notes the server has and is still working on (or that failed there). */
  server: ServerVoiceNote[];
  /** Notes just let go of, still being closed on the device (they show in the chat at once). */
  finishing: { clientId: string; durationMs: number; target: VoiceNoteTarget }[];
};

type ServerVoiceNote = {
  clientId: string;
  status: "queued" | "transcribing" | "sending" | "failed";
  target: VoiceNoteTarget;
  durationMs: number;
  segmentsDone: number;
  segmentsTotal: number;
  error: string | null;
};

/**
 * Every request gives up after a while: a half-open connection must not hold the upload lock
 * (and the draining flag) forever.
 */
function makeSend(timeoutMs: (path: string) => number): VoiceNoteFetch {
  return async (path, { spaceId, headers, signal, ...init }) => {
    const reqSignal = deadlineSignal(timeoutMs(path), signal ?? undefined);
    try {
      return await fetch(path, {
        ...init,
        signal: reqSignal,
        credentials: "include",
        headers: withSpaceHeaders(headers, spaceId),
      });
    } catch (error) {
      if (isTimeoutError(error) || (reqSignal.aborted && !signal?.aborted)) {
        throw new Error("The request timed out.");
      }
      throw error;
    }
  };
}

const REQUEST_TIMEOUT_MS = 60_000;
/** A part is a few hundred kilobytes: allow a slow mobile connection more time. */
const PART_TIMEOUT_MS = 180_000;
const send_ = makeSend((path) =>
  /\/parts\/\d+$/.test(path) ? PART_TIMEOUT_MS : REQUEST_TIMEOUT_MS,
);

const previewUrls = new Map<string, string>();

function previewFor(key: string, blob: Blob, mime: string): string | undefined {
  if (!mime.startsWith("image/")) return undefined;
  const existing = previewUrls.get(key);
  if (existing) return existing;
  try {
    const url = URL.createObjectURL(blob);
    previewUrls.set(key, url);
    return url;
  } catch {
    return undefined;
  }
}

function dropPreviews(prefix: string) {
  for (const [key, url] of previewUrls) {
    if (!key.startsWith(prefix)) continue;
    URL.revokeObjectURL(url);
    previewUrls.delete(key);
  }
}

function readArtifactError(status: number, text: string): Error & { status: number } {
  let message = `Upload failed (${status}).`;
  try {
    const parsed = JSON.parse(text) as { error?: unknown; message?: unknown };
    if (typeof parsed.error === "string" && parsed.error) message = parsed.error;
    else if (typeof parsed.message === "string" && parsed.message) message = parsed.message;
  } catch {
    // Non-JSON response; status message is enough.
  }
  const error = new Error(message) as Error & { status: number };
  error.status = status;
  return error;
}

/**
 * The device side of voice notes: record to storage, keep a queue, and upload it whenever
 * the connection allows. One instance per page; tabs share the queue through IndexedDB and
 * take turns uploading through a Web Lock.
 */
class VoiceNotes {
  private snapshot: VoiceNotesSnapshot = {
    recording: null,
    queue: [],
    progress: {},
    meters: {},
    companionPreviews: {},
    online: typeof navigator === "undefined" ? true : navigator.onLine,
    server: [],
    finishing: [],
  };
  private readonly listeners = new Set<() => void>();
  private readonly recorder: VoiceNoteRecorder;
  private draining: Promise<void> | null = null;
  private again = false;
  private started = false;
  private starting: { clientId: string; stop: boolean | null } | null = null;
  private stagedWrite: Promise<void> = Promise.resolve();
  private readonly pendingText = new Map<string, string>();
  private readonly speeds = new Map<string, SpeedTracker>();
  private readonly uploadAborts = new Map<string, AbortController>();
  private readonly uploadProgress = new Map<
    string,
    { compLoaded: number; compTotal: number; audioLoaded: number; audioTotal: number }
  >();
  private serverReading = false;
  private serverAgain = false;
  private readonly noticeListeners = new Set<(text: string) => void>();

  constructor(private readonly store: VoiceNoteStore) {
    this.recorder = new VoiceNoteRecorder(store, () => void this.stop(true), undefined, {
      // The microphone was taken away or storage failed: keep and send what exists.
      onInterrupted: (message) => {
        this.notify(message);
        void this.stop(true);
      },
      onNotice: (message) => this.notify(message),
    });
  }

  /** Short messages for the person ("could not save the recording"); the composer shows them. */
  subscribeNotice = (listener: (text: string) => void): (() => void) => {
    this.noticeListeners.add(listener);
    return () => this.noticeListeners.delete(listener);
  };

  private notify(text: string) {
    for (const listener of this.noticeListeners) listener(text);
  }

  get state(): VoiceNotesSnapshot {
    return this.snapshot;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): VoiceNotesSnapshot => this.snapshot;

  private set(next: Partial<VoiceNotesSnapshot>) {
    this.snapshot = { ...this.snapshot, ...next };
    for (const listener of this.listeners) listener();
  }

  private async refresh() {
    const queue = (await this.store.listNotes()).filter((n) => n.state !== "recording");
    const companions = (await this.store.listCompanions?.()) ?? [];
    const companionPreviews: Record<string, string[]> = {};
    for (const row of companions) {
      const url = previewFor(`voice:${row.clientId}:${row.index}`, row.blob, row.mimeType);
      if (!url) continue;
      const list = companionPreviews[row.clientId] ?? [];
      list[row.index] = url;
      companionPreviews[row.clientId] = list;
    }
    this.set({ queue, companionPreviews });
  }

  /** Recovers interrupted recordings and starts sending; safe to call more than once. */
  start() {
    if (this.started || typeof window === "undefined") return;
    this.started = true;
    window.addEventListener("online", () => {
      this.set({ online: true });
      this.kick(true);
      // Recording stays on the device. Coming back online only drains what was already sent.
    });
    window.addEventListener("offline", () => this.set({ online: false }));
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") return;
      this.kick();
      this.serverChanged();
    });
    setInterval(() => {
      // Nothing waiting locally: no need to poll IndexedDB or /api/voice-notes on a timer.
      if (this.snapshot.queue.length === 0) return;
      this.kick();
    }, SWEEP_MS);
    void recoverInterruptedNotes(this.store, null)
      .then(() => this.refresh())
      .then(() => {
        if (this.snapshot.queue.length > 0) this.kick();
        this.serverChanged();
      });
  }

  private recordingClientId(): string | null {
    return this.snapshot.recording?.clientId ?? this.starting?.clientId ?? null;
  }

  /** Starting: the microphone prompt may still be open. */
  get busy(): boolean {
    return this.starting !== null;
  }

  async record(input: { spaceId: string | null; target: VoiceNoteTarget }) {
    if (this.recorder.active || this.starting) return;
    const clientId = newClientId();
    this.starting = { clientId, stop: null };
    const starting = this.starting;
    try {
      const note = await this.recorder.start({ clientId, ...input });
      this.set({ recording: { clientId, startedAt: note.startedAt, target: note.target } });
    } catch (error) {
      this.pendingText.delete(clientId);
      await bestEffort("clear voice note companions", this.clearCompanions(clientId));
      throw error;
    } finally {
      this.starting = null;
    }
    // Released (or discarded) before the microphone opened.
    if (starting.stop !== null) await this.stop(starting.stop);
  }

  /** `send` queues the note (and uploads it when online); otherwise it is discarded. */
  async stop(send: boolean) {
    if (this.starting) {
      this.starting.stop = send;
      return;
    }
    if (!this.recorder.active) return;
    const clientId = this.snapshot.recording?.clientId ?? null;
    const recording = this.snapshot.recording;
    const companionText = clientId ? this.pendingText.get(clientId) : undefined;
    if (clientId) this.pendingText.delete(clientId);
    const dropFinishing = () =>
      this.set({ finishing: this.snapshot.finishing.filter((note) => note.clientId !== clientId) });
    this.set({
      recording: null,
      finishing:
        send && recording
          ? [
              ...this.snapshot.finishing,
              {
                clientId: recording.clientId,
                durationMs: Math.max(0, Date.now() - recording.startedAt),
                target: recording.target,
              },
            ]
          : this.snapshot.finishing,
    });
    try {
      const finished = await this.recorder.finish(send);
      if (send && finished && companionText) {
        await this.store.putNote({ ...finished, companionText });
      }
      await this.stagedWrite;
      this.stagedWrite = Promise.resolve();
      if (!send && clientId) {
        await this.clearCompanions(clientId);
      }
      await this.refresh();
      dropFinishing();
      if (send) this.kick(true);
    } catch {
      // Callers fire and forget; a storage failure ends here as a message, not a rejection.
      dropFinishing();
      this.notify("Could not save the recording");
      void bestEffort("refresh voice notes", this.refresh());
    }
  }

  /** Files or photos the person picked before tapping send on this recording. */
  stageCompanions(files: { name: string; mimeType: string; file: Blob }[]) {
    const clientId = this.recordingClientId();
    if (!clientId) return;
    if (!files.length) {
      this.stagedWrite = this.clearCompanions(clientId);
      return;
    }
    const rows: VoiceNoteCompanion[] = files.map((file, index) => ({
      clientId,
      index,
      name: file.name,
      mimeType:
        file.mimeType ||
        inferAttachmentMimeType(file.name, file.mimeType) ||
        "application/octet-stream",
      blob: file.file,
      uploadNonce: `voice-companion:${clientId}:${index}`,
    }));
    const urls = rows
      .map((row) => previewFor(`voice:${clientId}:${row.index}`, row.blob, row.mimeType))
      .filter((url): url is string => Boolean(url));
    if (urls.length) {
      this.set({
        companionPreviews: { ...this.snapshot.companionPreviews, [clientId]: urls },
      });
    }
    this.stagedWrite = (this.store.deleteCompanions?.(clientId) ?? Promise.resolve()).then(
      () => this.store.putCompanions?.(rows) ?? Promise.resolve(),
    );
  }

  /** Typed or pasted draft text staged to go in the same message as this voice note. */
  stageCompanionText(text: string) {
    const clientId = this.recordingClientId();
    if (!clientId) return;
    const trimmed = text.trim();
    if (trimmed) this.pendingText.set(clientId, trimmed);
    else this.pendingText.delete(clientId);
  }

  private async clearCompanions(clientId: string) {
    dropPreviews(`voice:${clientId}:`);
    await this.store.deleteCompanions?.(clientId);
    if (clientId in this.snapshot.companionPreviews) {
      const companionPreviews = { ...this.snapshot.companionPreviews };
      delete companionPreviews[clientId];
      this.set({ companionPreviews });
    }
  }

  private async uploadCompanions(
    note: LocalVoiceNote,
    signal: AbortSignal | undefined,
    onProgress: (loaded: number, total: number) => void,
  ): Promise<void> {
    const rows = (await this.store.listCompanions?.(note.clientId)) ?? [];
    if (!rows.length) return;
    const total = rows.reduce((sum, row) => sum + row.blob.size, 0);
    let base = 0;
    for (const row of rows) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      if (!row.artifactId) {
        const params = new URLSearchParams({
          ...note.target,
          mimeType: row.mimeType,
          clientNonce: row.uploadNonce,
        });
        const res = await xhrSend({
          url: `/api/artifacts?${params}`,
          method: "POST",
          headers: withSpaceHeaders(
            {
              "content-type": "application/octet-stream",
              "x-rakazo-file-name": encodeURIComponent(row.name),
            },
            note.spaceId ?? selectedSpaceId(),
          ),
          body: row.blob,
          signal,
          onProgress: (loaded, fileTotal) =>
            onProgress(base + loaded, Math.max(total, base + fileTotal)),
        });
        if (!res.ok) throw readArtifactError(res.status, await res.text());
        const artifact = (await res.json()) as { id?: string };
        if (!artifact.id) throw new Error("Upload failed.");
        row.artifactId = artifact.id;
        await this.store.putCompanions?.([row]);
      }
      base += row.blob.size;
      onProgress(base, total);
    }
  }

  private noteMeter(clientId: string, loaded: number, total: number) {
    const tracker = this.speeds.get(clientId) ?? new SpeedTracker();
    this.speeds.set(clientId, tracker);
    const meter = tracker.sample(loaded, total);
    this.set({ meters: { ...this.snapshot.meters, [clientId]: meter } });
  }

  private clearNoteTracking(clientId: string) {
    this.uploadAborts.delete(clientId);
    this.uploadProgress.delete(clientId);
    this.speeds.delete(clientId);
    if (clientId in this.snapshot.meters || clientId in this.snapshot.progress) {
      const meters = { ...this.snapshot.meters };
      const progress = { ...this.snapshot.progress };
      delete meters[clientId];
      delete progress[clientId];
      this.set({ meters, progress });
    }
  }

  async discard(clientId: string) {
    this.uploadAborts.get(clientId)?.abort();
    const note = await this.store.getNote(clientId);
    await this.store.deleteNote(clientId);
    // An upload that began left a note on the server that the person cannot see or delete, and
    // enough of those block new notes until they expire.
    if (note && note.state !== "recording") {
      await bestEffort(
        "delete a discarded voice note on the server",
        send_(`/api/voice-notes/${encodeURIComponent(clientId)}`, {
          method: "DELETE",
          spaceId: note.spaceId,
        }),
      );
    }
    await this.clearCompanions(clientId);
    this.clearNoteTracking(clientId);
    await this.refresh();
  }

  async retry(clientId: string) {
    const note = await this.store.getNote(clientId);
    if (!note || note.state === "recording") return;
    await this.store.putNote({ ...note, state: "pending", retryAt: undefined, error: undefined });
    await this.refresh();
    this.kick(true);
  }

  /** Re-reads the server's notes; called when the live stream says they changed. */
  serverChanged() {
    if (typeof window === "undefined" || this.serverReading) {
      this.serverAgain = true;
      return;
    }
    this.serverReading = true;
    void (async () => {
      try {
        do {
          this.serverAgain = false;
          const res = await send_("/api/voice-notes", {
            method: "GET",
            spaceId: selectedSpaceId(),
          });
          if (!res.ok) break;
          const body = (await res.json()) as { notes?: ServerVoiceNote[] };
          this.set({ server: Array.isArray(body.notes) ? body.notes : [] });
        } while (this.serverAgain);
      } catch {
        // Offline; the stream signals again when it reconnects.
      } finally {
        this.serverReading = false;
      }
    })();
  }

  async retryOnServer(clientId: string) {
    await send_(`/api/voice-notes/${encodeURIComponent(clientId)}/retry`, {
      method: "POST",
      spaceId: selectedSpaceId(),
    });
    this.serverChanged();
  }

  async deleteOnServer(clientId: string) {
    await send_(`/api/voice-notes/${encodeURIComponent(clientId)}`, {
      method: "DELETE",
      spaceId: selectedSpaceId(),
    });
    this.serverChanged();
  }

  /** Starts an upload pass; `now` ignores backoff (the connection just came back). */
  kick(now = false) {
    if (now) void this.clearBackoff().then(() => this.drain());
    else void this.drain();
  }

  private async clearBackoff() {
    for (const note of await this.store.listNotes()) {
      if (note.state === "pending" && note.retryAt !== undefined) {
        await this.store.putNote({ ...note, retryAt: undefined });
      }
    }
  }

  private drain(): Promise<void> {
    if (this.draining) {
      this.again = true;
      return this.draining;
    }
    this.draining = (async () => {
      do {
        this.again = false;
        // Picks up a note another tab was recording when it closed.
        await recoverInterruptedNotes(this.store, this.recordingClientId());
        let sentAny = false;
        await this.withLock(async () => {
          const send: VoiceNoteFetch = async (path, init) => {
            const match = path.match(/\/api\/voice-notes\/([^/]+)\/parts\//);
            if (!(init.body instanceof Blob) || !match?.[1]) return send_(path, init);
            const clientId = decodeURIComponent(match[1]);
            const track = this.uploadProgress.get(clientId);
            const audioBase = track?.audioLoaded ?? 0;
            const partSize = init.body.size;
            return xhrSend({
              url: path,
              method: init.method ?? "PUT",
              headers: withSpaceHeaders(init.headers, init.spaceId),
              body: init.body,
              signal: init.signal ?? undefined,
              onProgress: (loaded, total) => {
                const current = this.uploadProgress.get(clientId);
                if (!current) return;
                const combinedTotal = Math.max(
                  current.compTotal + current.audioTotal,
                  current.compTotal + audioBase + total,
                );
                this.noteMeter(
                  clientId,
                  current.compLoaded + audioBase + loaded,
                  combinedTotal || 1,
                );
              },
            }).then((res) => {
              const current = this.uploadProgress.get(clientId);
              if (current && res.ok) {
                current.audioLoaded = Math.min(current.audioTotal, audioBase + partSize);
              }
              return res;
            });
          };
          const drained = await drainQueue(this.store, send, {
            onChange: () => void this.refresh(),
            signalFor: (clientId) => {
              const controller = new AbortController();
              this.uploadAborts.set(clientId, controller);
              return controller.signal;
            },
            beforeUpload: async (note, signal) => {
              this.uploadProgress.set(note.clientId, {
                compLoaded: 0,
                compTotal: 0,
                audioLoaded: 0,
                audioTotal: note.bytes,
              });
              try {
                await this.uploadCompanions(note, signal, (loaded, total) => {
                  const current = this.uploadProgress.get(note.clientId);
                  if (!current) return;
                  current.compLoaded = loaded;
                  current.compTotal = total;
                  this.noteMeter(note.clientId, loaded, total + current.audioTotal || 1);
                });
              } catch (error) {
                if (isAbortError(error)) throw error;
                const status = (error as { status?: number }).status;
                if (
                  status !== undefined &&
                  status >= 400 &&
                  status < 500 &&
                  status !== 401 &&
                  status !== 403 &&
                  status !== 408 &&
                  status !== 429
                ) {
                  throw new VoiceNoteRejected(
                    error instanceof Error ? error.message : "Could not upload attached files.",
                  );
                }
                throw error;
              }
            },
            onProgress: (clientId, fraction) => {
              const current = this.uploadProgress.get(clientId);
              if (current) {
                current.audioLoaded = fraction * current.audioTotal;
                const total = current.compTotal + current.audioTotal;
                this.noteMeter(clientId, current.compLoaded + current.audioLoaded, total || 1);
              }
              this.set({ progress: { ...this.snapshot.progress, [clientId]: fraction } });
            },
            completeBody: async (note) => {
              const companions = (await this.store.listCompanions?.(note.clientId)) ?? [];
              const ids = companions
                .filter((row) => Boolean(row.artifactId))
                .map((row) => row.artifactId!);
              const text = note.companionText?.trim();
              if (!ids.length && !text) return undefined;
              return JSON.stringify({
                ...(ids.length ? { companionArtifactIds: ids } : {}),
                ...(text ? { text } : {}),
              });
            },
            onDone: (clientId) => {
              this.uploadAborts.delete(clientId);
              this.uploadProgress.delete(clientId);
            },
          });
          sentAny = drained.sent.length > 0;
          for (const clientId of drained.sent) {
            await this.clearCompanions(clientId);
            this.clearNoteTracking(clientId);
          }
        });
        await this.refresh();
        if (sentAny) this.serverChanged();
      } while (this.again);
    })().finally(() => {
      this.draining = null;
    });
    return this.draining;
  }

  private async withLock(work: () => Promise<unknown>) {
    const locks = (navigator as Navigator & { locks?: LockManager }).locks;
    if (!locks) {
      await work();
      return;
    }
    // Another tab already uploading means this pass has nothing to add.
    await locks.request("rakazo-voice-notes-upload", { ifAvailable: true }, async (lock) => {
      if (lock) await work();
    });
  }
}

function createStore(): VoiceNoteStore {
  try {
    // The first IndexedDB failure (blocked, full, broken) moves the notes to memory for good.
    if (typeof indexedDB !== "undefined") return failoverVoiceNoteStore(indexedDbVoiceNoteStore());
  } catch {
    // Private modes can block IndexedDB; notes then live only while the tab is open.
  }
  return memoryVoiceNoteStore();
}

export const voiceNotes = new VoiceNotes(createStore());
export { voiceNotesSupported };
