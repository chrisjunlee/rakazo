import type { RefObject } from "react";
import { useRef } from "react";
import { hasOpenDialog } from "../../../lib/platform/has-open-dialog";
import { useEventListener } from "../../../lib/use-event-listener";
import { isApplePlatform, isEditableTarget, primaryModifier } from "../shell-shortcuts";
import type { useHoldToTalk } from "./hold-to-talk";
import type { useVoiceNoteRecorder } from "./voice-note-controls";

function useVoiceNoteShortcut({
  talk,
  available,
  textareaRef,
}: {
  talk: ReturnType<typeof useVoiceNoteRecorder>;
  available: boolean;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
}) {
  // Cmd/Ctrl+D records a voice note like the mic button: tap to record hands-free (press
  // again to send), or hold to talk and release to send. Escape discards.
  const dictateKey = useRef({ talk, available: false, downAt: 0 });
  dictateKey.current = { talk, available, downAt: dictateKey.current.downAt };
  useEventListener(window, "keydown", (event) => {
    const { talk, available } = dictateKey.current;
    if (!available && !talk.recording) return;
    if (talk.recording && event.key === "Escape" && !hasOpenDialog(document)) {
      event.preventDefault();
      talk.cancel();
      return;
    }
    if (event.repeat || event.altKey || event.shiftKey || event.key?.toLowerCase() !== "d") return;
    if (!primaryModifier(event, isApplePlatform())) return;
    if (talk.recording) {
      // Pressed while typing elsewhere, it belongs to that field rather than this recording.
      if (!talk.recording.locked) return;
      if (
        (event.target !== textareaRef.current && isEditableTarget(event.target)) ||
        hasOpenDialog(document)
      )
        return;
      event.preventDefault();
      talk.submit();
    } else if (
      available &&
      (document.activeElement === textareaRef.current ||
        (!isEditableTarget(event.target) && !hasOpenDialog(document)))
    ) {
      event.preventDefault();
      dictateKey.current.downAt = Date.now();
      talk.startHeld();
    }
  });
  const releaseTalkKey = () => {
    const { talk, downAt } = dictateKey.current;
    if (!downAt || !talk.recording || talk.recording.locked) return;
    dictateKey.current.downAt = 0;
    talk.release(Date.now() - downAt);
  };
  useEventListener(window, "keyup", (event) => {
    const key = event.key?.toLowerCase();
    if (key !== "d" && key !== "control" && key !== "meta") return;
    releaseTalkKey();
  });
  // The keyup never arrives when the window loses focus or the page hides while the key is
  // held (alt-tab, a call, the screen locking): let go as if it had.
  useEventListener(window, "blur", releaseTalkKey);
  useEventListener(document, "visibilitychange", () => {
    if (document.visibilityState === "hidden") releaseTalkKey();
  });
}

/** Wires Cmd/Ctrl+D (and Escape while recording) for voice notes or live dictation fallback. */
export function useTalkShortcuts({
  canRecordVoiceNote,
  voiceNote,
  talk,
  disabled,
  onCall,
  phoneCallsEnabled,
  draftEmpty,
  textareaRef,
}: {
  canRecordVoiceNote: boolean;
  voiceNote: ReturnType<typeof useVoiceNoteRecorder>;
  talk: ReturnType<typeof useHoldToTalk>;
  disabled?: boolean;
  onCall: boolean;
  phoneCallsEnabled?: boolean;
  draftEmpty: boolean;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
}) {
  useVoiceNoteShortcut({
    talk: voiceNote,
    available: !disabled && !onCall && canRecordVoiceNote,
    textareaRef,
  });
  useDictationShortcut({
    talk,
    available:
      !canRecordVoiceNote && Boolean(phoneCallsEnabled) && !disabled && !onCall && draftEmpty,
    enabled: !canRecordVoiceNote,
    textareaRef,
  });
}

function useDictationShortcut({
  talk,
  available,
  enabled,
  textareaRef,
}: {
  talk: ReturnType<typeof useHoldToTalk>;
  available: boolean;
  enabled: boolean;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const dictateKey = useRef({ talk, available: false, enabled: false });
  dictateKey.current = { talk, available, enabled };
  useEventListener(window, "keydown", (event) => {
    const { talk, available, enabled } = dictateKey.current;
    if (!enabled) return;
    if (event.repeat || event.altKey || event.shiftKey || event.key?.toLowerCase() !== "d") return;
    if (!primaryModifier(event, isApplePlatform())) return;
    if (talk.recording) {
      if (!talk.recording.locked || talk.transcribing) return;
      if (isEditableTarget(event.target) || hasOpenDialog(document)) return;
      event.preventDefault();
      talk.submit();
    } else if (available && document.activeElement === textareaRef.current) {
      event.preventDefault();
      talk.startHandsFree();
    }
  });
}
