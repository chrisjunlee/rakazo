import { useLingui } from "@lingui/react/macro";
import { useNow } from "@rakazo/chat-ui/hooks";
import { newClientId } from "@rakazo/core";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Progress,
  Textarea,
  toast,
} from "@rakazo/ui-web";
import { AlertTriangle, ArrowUp, Mic, Square, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { IconTooltip } from "../../../../components/IconTooltip";
import { Notice } from "../../../../components/Notice";
import type { DictationSnapshot } from "../../../../lib/calls/dictation";
import { dictation } from "../../../../lib/calls/dictation";
import { rosterWorkStatusLabel } from "../../../../lib/chat/roster-status";
import type { createSpaceRpc } from "../../../../lib/query/rpc";
import type { BulkBotTarget, BulkFailure } from "../bulk-bot-actions";
import { BULK_CONFIRM_THRESHOLD, runBulkBots } from "../bulk-bot-actions";
import type { BulkCompletionOptions } from "./bulk-dialog-shared";
import { BulkFailurePanel, botLabel, summarizeBotNames } from "./bulk-dialog-shared";

function isTargetAsleep(bot: BulkBotTarget): boolean {
  return bot.computerAsleep === true || bot.computerState === "asleep";
}

/** Bulk Send Prompt dialog: sends the same prompt simultaneously, confirming when targeting 5+ bots. */
export function BulkSendPromptDialog({
  bots,
  rpc,
  voiceTranscribe = true,
  onClose,
  onCompleted,
}: {
  bots: BulkBotTarget[];
  rpc: ReturnType<typeof createSpaceRpc>;
  voiceTranscribe?: boolean;
  onClose: () => void;
  onCompleted?: (options?: BulkCompletionOptions) => Promise<void>;
}) {
  const { t } = useLingui();
  const [text, setText] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [failures, setFailures] = useState<BulkFailure[]>([]);
  const [remainingBots, setRemainingBots] = useState<BulkBotTarget[]>(bots);
  const [voiceSnap, setVoiceSnap] = useState<DictationSnapshot>(dictation.state);
  const [recordingStartedAt, setRecordingStartedAt] = useState<number | null>(null);
  const [ownsVoice, setOwnsVoice] = useState(false);

  const textRef = useRef(text);
  textRef.current = text;
  const confirmingRef = useRef(confirming);
  confirmingRef.current = confirming;
  const busyRef = useRef(false);
  const remainingBotsRef = useRef(remainingBots);
  remainingBotsRef.current = remainingBots;
  const autoSubmitOnVoiceRef = useRef(false);
  const ownedDictationRef = useRef(false);

  const isListening = ownsVoice && voiceSnap.status === "listening";
  const isTranscribing = ownsVoice && voiceSnap.status === "transcribing";
  const voiceActive = isListening || isTranscribing;
  const now = useNow(isListening ? 500 : null);
  const elapsedSec = recordingStartedAt
    ? Math.max(0, Math.floor((now - recordingStartedAt) / 1000))
    : 0;

  useEffect(() => dictation.subscribe(setVoiceSnap), []);

  useEffect(() => {
    setFailures([]);
    setProgress(null);
    setConfirming(false);
    setRemainingBots(bots);
  }, [bots]);

  useEffect(() => {
    return () => {
      autoSubmitOnVoiceRef.current = false;
      if (ownedDictationRef.current) {
        ownedDictationRef.current = false;
        dictation.stop("cancel");
      }
    };
  }, []);

  const trimmed = text.trim();
  const busy = progress !== null;
  busyRef.current = busy;
  const busyCount = remainingBots.filter((bot) =>
    Boolean(rosterWorkStatusLabel(bot.status)),
  ).length;
  const asleepCount = remainingBots.filter((bot) => isTargetAsleep(bot)).length;

  const execute = useCallback(
    async (targets: BulkBotTarget[], overrideText?: string) => {
      const payload = (overrideText ?? textRef.current).trim();
      if (!payload || targets.length === 0 || busyRef.current) return;
      busyRef.current = true;
      setFailures([]);
      setProgress({ done: 0, total: targets.length });
      const outcome = await runBulkBots(
        targets,
        (bot) =>
          rpc.threads.send(
            {
              botId: bot.id,
              text: payload,
              clientNonce: newClientId(),
            },
            { context: { spaceId: bot.spaceId } },
          ),
        (done, total) => setProgress({ done, total }),
        t`Failed to send`,
      );
      busyRef.current = false;
      setProgress(null);
      setConfirming(false);
      if (outcome.failed.length > 0) {
        setFailures(outcome.failed);
        setRemainingBots(outcome.failed.map((item) => item.bot));
        return;
      }
      await onCompleted?.({ includeArchived: false, clearSelection: true });
      const sentLabel = botLabel(outcome.succeeded.length);
      toast.success(t`Sent prompt to ${sentLabel}.`);
      onClose();
    },
    [onClose, onCompleted, rpc, t],
  );

  const submitPrompt = useCallback(
    (overrideText?: string) => {
      const payload = (overrideText ?? textRef.current).trim();
      const targets = remainingBotsRef.current;
      if (!payload || busyRef.current || targets.length === 0) return;
      const needsConfirm = targets.length >= BULK_CONFIRM_THRESHOLD;
      if (needsConfirm && !confirmingRef.current) {
        setConfirming(true);
        return;
      }
      void execute(targets, payload);
    },
    [execute],
  );

  const onSubmit = () => {
    if (isListening || isTranscribing) return;
    submitPrompt();
  };

  const startVoiceRecording = () => {
    if (busy || confirming || voiceActive) return;
    autoSubmitOnVoiceRef.current = false;
    ownedDictationRef.current = true;
    setOwnsVoice(true);
    setRecordingStartedAt(Date.now());
    void dictation.listen({
      mode: "hold",
      transcribe: voiceTranscribe,
      onFinal: (spoken) => {
        const cleaned = spoken.trim();
        ownedDictationRef.current = false;
        setRecordingStartedAt(null);
        const shouldSubmit = autoSubmitOnVoiceRef.current;
        autoSubmitOnVoiceRef.current = false;
        if (!cleaned) return;
        const current = textRef.current;
        const next = current.trim() ? `${current.trimEnd()} ${cleaned}` : cleaned;
        textRef.current = next;
        setText(next);
        if (shouldSubmit) {
          submitPrompt(next);
        }
      },
    });
  };

  const stopVoiceRecording = (andSubmit: boolean) => {
    if (!isListening) return;
    autoSubmitOnVoiceRef.current = andSubmit;
    setRecordingStartedAt(null);
    dictation.submitHold();
  };

  const discardVoiceRecording = () => {
    autoSubmitOnVoiceRef.current = false;
    setRecordingStartedAt(null);
    if (ownedDictationRef.current) {
      ownedDictationRef.current = false;
      dictation.stop("cancel");
    }
    setOwnsVoice(false);
  };

  const handleDialogClose = () => {
    if (busy) return;
    discardVoiceRecording();
    onClose();
  };

  const targetCount = remainingBots.length;
  const targetLabel = botLabel(targetCount);
  const headerLabel = botLabel(bots.length);

  return (
    <Dialog open onOpenChange={(open) => (!open ? handleDialogClose() : undefined)}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl"
        data-testid="bulk-send-prompt-dialog"
      >
        <DialogHeader>
          <DialogTitle>
            {confirming ? t`Confirm bulk send to ${targetLabel}` : t`Send prompt to ${headerLabel}`}
          </DialogTitle>
          <DialogDescription>{summarizeBotNames(remainingBots)}</DialogDescription>
        </DialogHeader>

        {confirming ? (
          <div className="space-y-3" data-testid="bulk-send-confirm-step">
            <Notice tone="warning">
              {t`You are about to send the same prompt to all ${targetCount} selected bots at once.`}
            </Notice>
            <div className="max-h-60 overflow-y-auto rounded-lg border border-border bg-muted/40 p-3.5 text-body-sm whitespace-pre-wrap text-foreground">
              {trimmed}
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {busyCount > 0 || asleepCount > 0 ? (
              <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-body-sm text-muted-foreground">
                <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
                <div className="flex flex-wrap gap-x-3 gap-y-0.5">
                  {busyCount > 0 ? (
                    <span>{t`${busyCount} currently working (prompt will queue)`}</span>
                  ) : null}
                  {asleepCount > 0 ? (
                    <span>{t`${asleepCount} asleep (will wake on send)`}</span>
                  ) : null}
                </div>
              </div>
            ) : null}
            {voiceActive ? (
              <div
                data-testid="bulk-voice-strip"
                className="flex min-h-7 items-center gap-2.5 rounded-lg border border-border bg-muted/40 px-3 py-1.5 text-body-sm"
              >
                <span
                  aria-hidden="true"
                  className="size-2 shrink-0 animate-pulse rounded-full bg-destructive"
                />
                {isListening ? (
                  <span className="shrink-0 tabular-nums text-foreground/80">
                    {Math.floor(elapsedSec / 60)}:{String(elapsedSec % 60).padStart(2, "0")}
                  </span>
                ) : null}
                <span
                  dir="auto"
                  aria-live="polite"
                  className={`truncate ${voiceSnap.transcript ? "text-foreground" : "text-muted-foreground"}`}
                >
                  {isTranscribing
                    ? t`Transcribing voice prompt…`
                    : voiceSnap.transcript || t`Recording… tap stop to transcribe`}
                </span>
              </div>
            ) : ownsVoice && voiceSnap.error ? (
              <Notice tone="warning">{voiceSnap.error}</Notice>
            ) : null}
            <Textarea
              autoFocus
              rows={10}
              value={text}
              disabled={busy}
              data-testid="bulk-send-prompt-input"
              className="min-h-[240px] max-h-[50vh] resize-y text-body leading-relaxed"
              placeholder={t`Write or dictate a prompt to send to all ${targetCount} selected bots…`}
              onChange={(event) => {
                textRef.current = event.target.value;
                setText(event.target.value);
              }}
              onKeyDown={(event) => {
                if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
                  event.preventDefault();
                  onSubmit();
                }
              }}
            />
            <p className="text-caption text-muted-foreground">
              {t`Press Ctrl+Enter (Cmd+Enter on Mac) to send.`}
            </p>
          </div>
        )}

        {progress ? (
          <div className="space-y-1.5" data-testid="bulk-progress">
            <p className="text-label text-muted-foreground tabular-nums">
              {t`Sending ${progress.done} of ${progress.total}…`}
            </p>
            <Progress value={(progress.done / Math.max(progress.total, 1)) * 100} />
          </div>
        ) : null}

        <BulkFailurePanel
          failures={failures}
          busy={busy}
          onRetry={() => void execute(failures.map((item) => item.bot))}
        />

        <DialogFooter>
          {confirming ? (
            <>
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() => setConfirming(false)}
              >
                {t`Back`}
              </Button>
              <Button
                type="button"
                disabled={busy || targetCount === 0}
                data-testid="bulk-send-confirm-button"
                onClick={() => void execute(remainingBots)}
              >
                {busy ? t`Sending…` : t`Confirm & send to ${targetLabel}`}
              </Button>
            </>
          ) : (
            <div className="flex w-full items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {isListening ? (
                  <>
                    <IconTooltip label={t`Discard recording`}>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={t`Discard recording`}
                        data-testid="bulk-voice-discard"
                        disabled={busy}
                        onClick={discardVoiceRecording}
                        className="shrink-0 rounded-full text-muted-foreground hover:text-foreground"
                      >
                        <Trash2 size={16} strokeWidth={1.8} />
                      </Button>
                    </IconTooltip>
                    <IconTooltip label={t`Stop & transcribe`}>
                      <Button
                        type="button"
                        size="icon"
                        aria-label={t`Stop recording`}
                        data-testid="bulk-voice-stop"
                        disabled={busy}
                        onClick={() => stopVoiceRecording(false)}
                        className="shrink-0 animate-pulse rounded-full bg-destructive-fill text-destructive-foreground shadow-sm hover:bg-destructive-fill/90"
                      >
                        <Square size={11} strokeWidth={0} fill="currentColor" />
                      </Button>
                    </IconTooltip>
                    <IconTooltip label={t`Send voice prompt`}>
                      <Button
                        type="button"
                        size="icon"
                        aria-label={t`Stop & send`}
                        data-testid="bulk-voice-send"
                        disabled={busy}
                        onClick={() => stopVoiceRecording(true)}
                        className="shrink-0 rounded-full shadow-sm"
                      >
                        <ArrowUp size={16} strokeWidth={2.2} />
                      </Button>
                    </IconTooltip>
                  </>
                ) : (
                  <IconTooltip label={isTranscribing ? t`Transcribing…` : t`Tap to record`}>
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      aria-label={t`Record voice prompt`}
                      data-testid="bulk-voice-mic"
                      disabled={busy || isTranscribing}
                      onClick={startVoiceRecording}
                      className="shrink-0 rounded-full text-foreground/75"
                    >
                      <Mic size={16} strokeWidth={1.8} />
                    </Button>
                  </IconTooltip>
                )}
              </div>
              <div className="flex items-center gap-2">
                <Button type="button" variant="ghost" disabled={busy} onClick={handleDialogClose}>
                  {t`Cancel`}
                </Button>
                <Button
                  type="button"
                  disabled={!trimmed || busy || isListening || isTranscribing || targetCount === 0}
                  data-testid="bulk-send-prompt-submit"
                  onClick={onSubmit}
                >
                  {busy ? t`Sending…` : t`Send to ${targetLabel}`}
                </Button>
              </div>
            </div>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
