import { AudioConversionError } from "../voice-note-audio.js";

/** An error whose message is fit to show the member who recorded the note. */
export class VoiceNoteUserError extends Error {}

/** Nothing can transcribe: retrying will not help until a connection is added. */
export class NoTranscriberError extends VoiceNoteUserError {
  constructor() {
    super("Voice transcription is unavailable. Check the local speech server, then retry.");
  }
}

/** The upload does not match what was declared; processing it again will not change that. */
export class NoteRejectedError extends VoiceNoteUserError {}

/** What the member sees of a failure; the cause (paths, ffmpeg output) is only logged. */
export function publicVoiceNoteError(error: unknown): string {
  if (error instanceof VoiceNoteUserError) return error.message;
  if (error instanceof AudioConversionError) return "That recording could not be converted.";
  return "Voice note processing failed. Try again later.";
}

export class VoiceNoteRequestError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 413 | 429,
    message: string,
  ) {
    super(message);
  }
}
