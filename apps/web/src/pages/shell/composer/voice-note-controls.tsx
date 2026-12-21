import { useLingui } from "@lingui/react/macro";
import { useNow, useTimeout } from "@rakazo/chat-ui/hooks";
import type { AgentSkillCatalogEntry } from "@rakazo/contracts";
import { serializeComposerPrompt } from "@rakazo/core";
import { Button, cn } from "@rakazo/ui-web";
import { ArrowUp, Mic, Square, Trash2 } from "lucide-react";
import type { RefObject } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { IconTooltip } from "../../../components/IconTooltip";
import {
  beginComposerDraftSubmission,
  settleComposerDraftSubmission,
} from "../../../lib/composer/composer-draft";
import type { ArtifactTarget } from "../../../lib/pages/artifact-open";
import { selectedSpaceId } from "../../../lib/query/rpc";
import { voiceNotes } from "../../../lib/voice-notes/voice-notes";
import type { PendingAttachment } from "../chat/chat-shared";

/** A Ctrl/Cmd+D press shorter than this is a tap: it keeps recording hands-free. */
export const VOICE_NOTE_TAP_MS = 350;
/** Taps on stop this soon after starting are the tail of a double tap and are ignored. */
export const VOICE_NOTE_STRAY_TAP_MS = 500;
const HINT_MS = 2_500;

type Recording = { locked: boolean; startedAt: number } | null;

/**
 * Voice notes: tap the mic to start recording, tap the red button in its place to stop and
 * send (Ctrl/Cmd+D also supports hold-to-talk). Nothing is transcribed while recording: the
 * note is stored on the device, uploaded when there is a connection, and transcribed by the
 * server after it arrives.
 */
export function useVoiceNoteRecorder({
  target,
  enabled = true,
  disabled,
  onBeforeStop,
}: {
  target: ArtifactTarget;
  /** When false, skips starting the background queue (e.g. unsupported browser/jsdom fallback). */
  enabled?: boolean;
  disabled?: boolean;
  /** Runs before the recording is queued or discarded, so attachments and text can ride along. */
  onBeforeStop?: (send: boolean) => void;
}) {
  const [recording, setRecording] = useState<Recording>(null);
  // A new object shows the notice for another HINT_MS.
  const [notice, setNotice] = useState<{ text: string } | null>(null);
  useTimeout(() => setNotice(null), notice ? HINT_MS : null, notice);
  const recordingRef = useRef(recording);
  const targetRef = useRef(target);
  targetRef.current = target;
  const beforeStop = useRef(onBeforeStop);
  beforeStop.current = onBeforeStop;

  const showNotice = useCallback((text: string) => setNotice({ text }), []);

  const clear = useCallback(() => {
    recordingRef.current = null;
    setRecording(null);
  }, []);

  // The hour limit (or another tab) can end the recording without this composer.
  useEffect(() => {
    if (!enabled) return;
    return voiceNotes.subscribe(() => {
      if (recordingRef.current && !voiceNotes.state.recording && !voiceNotes.busy) clear();
    });
  }, [clear, enabled]);

  // Start the upload queue even where the chat's pending-note list is not on the page.
  useEffect(() => {
    if (!enabled) return;
    voiceNotes.start();
  }, [enabled]);

  // The recorder reports a recording that could not be saved or was cut off (a call, a headset).
  useEffect(() => {
    if (!enabled) return;
    return voiceNotes.subscribeNotice(showNotice);
  }, [enabled, showNotice]);

  useEffect(
    () => () => {
      // Leaving mid-recording keeps what was said: it is sent like a release.
      if (recordingRef.current) {
        beforeStop.current?.(true);
        void voiceNotes.stop(true);
      }
    },
    [],
  );

  const start = useCallback(
    (locked: boolean) => {
      setNotice(null);
      const next = { locked, startedAt: Date.now() };
      recordingRef.current = next;
      setRecording(next);
      voiceNotes
        .record({ spaceId: selectedSpaceId(), target: targetRef.current })
        .catch((error: unknown) => {
          clear();
          showNotice(
            error instanceof DOMException && error.name === "NotAllowedError"
              ? "Allow microphone access to record"
              : "Could not start recording",
          );
        });
    },
    [clear, showNotice],
  );

  const submit = useCallback(() => {
    if (!recordingRef.current) return;
    // A double tap's second half lands on the stop button; that is not "stop".
    if (Date.now() - recordingRef.current.startedAt < VOICE_NOTE_STRAY_TAP_MS) return;
    clear();
    beforeStop.current?.(true);
    void voiceNotes.stop(true);
  }, [clear]);

  const cancel = useCallback(() => {
    if (!recordingRef.current) return;
    clear();
    beforeStop.current?.(false);
    void voiceNotes.stop(false);
  }, [clear]);

  const lock = useCallback(() => {
    const current = recordingRef.current;
    if (!current) return;
    const next = { ...current, locked: true };
    recordingRef.current = next;
    setRecording(next);
  }, []);

  const startHandsFree = useCallback(() => {
    if (disabled || recordingRef.current) return;
    start(true);
  }, [disabled, start]);

  /** Push-to-talk from the keyboard: starts unlocked; `release` decides tap or hold. */
  const startHeld = useCallback(() => {
    if (disabled || recordingRef.current) return;
    start(false);
  }, [disabled, start]);

  /** A short press keeps recording hands-free; a long one sends on release. */
  const release = useCallback(
    (heldMs: number) => {
      if (!recordingRef.current || recordingRef.current.locked) return;
      if (heldMs < VOICE_NOTE_TAP_MS) lock();
      else submit();
    },
    [lock, submit],
  );

  return {
    recording,
    /** Transcription happens on the server after sending, never while recording. */
    transcribing: false,
    transcript: "",
    notice: notice?.text ?? null,
    submit,
    cancel,
    startHandsFree,
    startHeld,
    release,
    buttonProps: {
      // A tap starts recording hands-free. It acts on click (after the finger lifts), so the
      // red stop button that takes the mic's place never receives this same tap.
      onClick: () => startHandsFree(),
      onContextMenu: (event: { preventDefault: () => void }) => event.preventDefault(),
    },
  };
}

export function voiceNoteUnavailableHint({
  voiceNotesEnabled,
  canRecordVoiceNote,
  phoneCallsEnabled,
}: {
  voiceNotesEnabled: boolean;
  canRecordVoiceNote: boolean;
  phoneCallsEnabled?: boolean;
}): string | undefined {
  return voiceNotesEnabled &&
    !canRecordVoiceNote &&
    !phoneCallsEnabled &&
    typeof window !== "undefined" &&
    !window.isSecureContext
    ? "Voice notes require HTTPS or localhost."
    : undefined;
}

/** Wires voice-note recording together with companion attachments and draft text in the composer. */
export function useComposerVoiceNote({
  target,
  enabled,
  disabled,
  pendingAttachments,
  onRemoveAttachment,
  selectedSkills,
  draftKeyRef,
  mountedRef,
  getText,
  onSubmitted,
}: {
  target: ArtifactTarget;
  enabled: boolean;
  disabled: boolean;
  pendingAttachments: PendingAttachment[];
  onRemoveAttachment: (attachment: PendingAttachment) => void;
  selectedSkills: readonly AgentSkillCatalogEntry[];
  draftKeyRef: RefObject<string>;
  mountedRef: RefObject<boolean>;
  getText: () => string;
  onSubmitted: () => void;
}) {
  const attachmentsRef = useRef(pendingAttachments);
  attachmentsRef.current = pendingAttachments;
  const removeAttachmentRef = useRef(onRemoveAttachment);
  removeAttachmentRef.current = onRemoveAttachment;
  const selectedSkillsRef = useRef(selectedSkills);
  selectedSkillsRef.current = selectedSkills;
  const getTextRef = useRef(getText);
  getTextRef.current = getText;
  const onSubmittedRef = useRef(onSubmitted);
  onSubmittedRef.current = onSubmitted;

  return useVoiceNoteRecorder({
    target,
    enabled,
    disabled,
    onBeforeStop: (send) => {
      if (!send) {
        voiceNotes.stageCompanions([]);
        voiceNotes.stageCompanionText("");
        return;
      }
      const files = attachmentsRef.current;
      if (files.length) {
        voiceNotes.stageCompanions(
          files.map((attachment) => ({
            name: attachment.file.name,
            mimeType: attachment.file.type,
            file: attachment.file,
          })),
        );
        for (const attachment of files) removeAttachmentRef.current(attachment);
      }
      const rawText = getTextRef.current();
      const companionText = serializeComposerPrompt(rawText, selectedSkillsRef.current).trim();
      if (companionText) {
        const submission = beginComposerDraftSubmission(draftKeyRef.current, rawText);
        voiceNotes.stageCompanionText(companionText);
        settleComposerDraftSubmission(draftKeyRef.current, submission, true);
        if (mountedRef.current) onSubmittedRef.current();
      }
    },
  });
}

function useSeconds(since: number, active: boolean): number {
  // Ticks only while recording; the strip is mounted all the time.
  const now = useNow(active ? 500 : null);
  return Math.max(0, Math.floor((now - since) / 1000));
}

/** Sits above the text field while recording: a live dot, the time, and recording status. */
export function VoiceNoteStrip({ talk }: { talk: ReturnType<typeof useVoiceNoteRecorder> }) {
  const startedAt = talk.recording?.startedAt ?? Date.now();
  const seconds = useSeconds(startedAt, talk.recording !== null);
  if (!talk.recording) return null;
  const hint = talk.recording.locked ? "Recording… tap the red button to send" : "Release to send";
  return (
    <div
      data-testid="hold-to-talk-strip"
      className="flex min-h-6 min-w-0 basis-full items-center gap-2.5 py-0.5 text-body"
    >
      <span
        aria-hidden="true"
        className="size-2 shrink-0 animate-pulse rounded-full bg-destructive"
      />
      <span className="shrink-0 tabular-nums text-foreground/80">
        {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
      </span>
      <span className="truncate text-muted-foreground" dir="auto" aria-live="polite">
        {hint}
      </span>
    </div>
  );
}

/** The microphone button, plus Discard/Stop/Send once recording. */
export function VoiceNoteControls({
  talk,
  disabled,
}: {
  talk: ReturnType<typeof useVoiceNoteRecorder>;
  disabled?: boolean;
}) {
  const { t } = useLingui();
  const { recording } = talk;
  if (recording?.locked) {
    return (
      <>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t`Discard recording`}
          onClick={talk.cancel}
          className="shrink-0 rounded-full text-muted-foreground hover:text-foreground"
        >
          <Trash2 size={16} strokeWidth={1.8} />
        </Button>
        {/* The mic stays where it was, now red: tapping it again stops and sends. */}
        <Button
          size="icon"
          aria-label="Stop and send recording"
          onClick={talk.submit}
          className="shrink-0 animate-pulse rounded-full bg-destructive-fill text-destructive-foreground shadow-sm hover:bg-destructive-fill/90"
        >
          <Square size={11} strokeWidth={0} fill="currentColor" />
        </Button>
        <Button
          size="icon"
          aria-label={t`Send recording`}
          onClick={talk.submit}
          className="shrink-0 rounded-full shadow-sm"
        >
          <ArrowUp size={16} strokeWidth={2.2} />
        </Button>
      </>
    );
  }
  return (
    <span className="relative inline-flex">
      {talk.notice && !recording ? (
        <span
          role="status"
          className="pointer-events-none absolute bottom-full end-0 mb-2 w-max max-w-64 rounded-lg border border-border bg-card px-2.5 py-1.5 text-label text-foreground shadow-md"
        >
          {talk.notice}
        </span>
      ) : null}
      <IconTooltip label="Tap to record">
        <Button
          variant="outline"
          size="icon"
          aria-label="Record voice note"
          disabled={disabled}
          {...talk.buttonProps}
          className={cn(
            "shrink-0 touch-none select-none rounded-full text-foreground/75 [-webkit-touch-callout:none]",
            recording &&
              "scale-125 border-destructive-fill bg-destructive-fill text-destructive-foreground hover:bg-destructive-fill hover:text-destructive-foreground dark:hover:bg-destructive-fill",
          )}
        >
          <Mic size={16} strokeWidth={1.8} />
        </Button>
      </IconTooltip>
    </span>
  );
}
