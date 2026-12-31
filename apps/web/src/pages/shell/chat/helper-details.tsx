import { Trans, useLingui } from "@lingui/react/macro";
import type { ThreadMessage } from "@rakazo/contracts";
import { Button, Field, FieldLabel, Input } from "@rakazo/ui-web";
import { FileText, Hand, Send, Square } from "lucide-react";
import type { FormEvent } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { IconTooltip } from "../../../components/IconTooltip";
import type { SubagentBlock } from "../../../components/messages/SubagentCard";
import { HelperDetails, HelperStatus } from "../../../components/messages/SubagentCard";
import { Notice } from "../../../components/Notice";
import { ChatPanelHeader } from "../panel-header";
import type { Panel } from "../right-panel-state";

export { HelperDetailsContext } from "../../../components/messages/SubagentCard";

/**
 * Rakazo's runtimes only support hard abort of a helper run, so soft Interrupt delivers a
 * targeted steering message asking the helper to pause its current step and report status.
 */
export const SOFT_INTERRUPT_HELPER_MESSAGE =
  "Please pause and wrap up your current step now, summarize progress so far, and wait for further steering before continuing.";

export type HelperPanelRpc = {
  threads: {
    send: (input: {
      botId?: string;
      groupId?: string;
      text: string;
      replyToMessageId: string;
      helperReply: true;
    }) => Promise<unknown>;
    stopHelper: (input: {
      botId?: string;
      groupId?: string;
      messageId: string;
    }) => Promise<unknown>;
    helperDetails?: (input: { botId?: string; groupId?: string; messageId: string }) => Promise<{
      message: ThreadMessage | null;
      depth: number | null;
      parentRunId: string | null;
    }>;
  };
};

type Selection = Pick<ThreadMessage, "id" | "threadId" | "runId"> & { agentId: string };

// Preserve inline expansion when a live helper is replaced by its saved row.
export function helperRowKey(message: ThreadMessage) {
  const helper = message.blocks.find((block) => block.kind === "subagent");
  return helper && message.runId
    ? JSON.stringify([message.threadId, message.runId, helper.agentId])
    : message.id;
}

export function selectedHelper(messages: readonly ThreadMessage[], selected: Selection) {
  const message = selectedHelperMessage(messages, selected);
  return message?.blocks.find(
    (b): b is SubagentBlock =>
      b.kind === "subagent" && (!selected.agentId || b.agentId === selected.agentId),
  );
}

function selectedHelperMessage(messages: readonly ThreadMessage[], selected: Selection) {
  // Live in-turn rows acquire a saved message id. A provider may reuse its call id on later turns.
  return (
    messages.find(
      (m) =>
        m.threadId === selected.threadId &&
        m.id === selected.id &&
        (selected.runId === undefined || m.runId === selected.runId),
    ) ??
    (selected.id.startsWith("subagent:") && selected.runId
      ? messages.find(
          (m) =>
            m.threadId === selected.threadId &&
            m.runId === selected.runId &&
            m.blocks.some((b) => b.kind === "subagent" && b.agentId === selected.agentId),
        )
      : undefined) ??
    (!selected.id.startsWith("subagent:")
      ? messages.find(
          (m) =>
            m.id === selected.id &&
            m.blocks.some(
              (b) => b.kind === "subagent" && (!selected.agentId || b.agentId === selected.agentId),
            ),
        )
      : undefined)
  );
}

export function useHelperDetails(
  messages: readonly ThreadMessage[] | undefined,
  panel: Panel,
  setPanel: (next: Panel) => void,
  jump: (id: string) => void,
  options?: {
    botId?: string;
    groupId?: string;
    rpc?: HelperPanelRpc;
    searchParams?: URLSearchParams;
    setSearchParams?: (next: URLSearchParams, options?: { replace?: boolean }) => void;
  },
) {
  const [selection, select] = useState<Selection>();
  const [remoteMessage, setRemoteMessage] = useState<ThreadMessage | null>(null);
  const jumpedRef = useRef<string | null>(null);
  const remoteAttemptedRef = useRef<string | null>(null);
  const requestedHelperId = options?.searchParams?.get("helper") ?? null;
  const requestedAgentId = options?.searchParams?.get("agent") ?? "";

  useEffect(() => {
    if (!requestedHelperId || !options?.setSearchParams) return;
    const match = messages?.find(
      (m) =>
        m.id === requestedHelperId &&
        m.blocks.some(
          (b) => b.kind === "subagent" && (!requestedAgentId || b.agentId === requestedAgentId),
        ),
    );
    if (match) {
      const block = match.blocks.find(
        (b): b is SubagentBlock =>
          b.kind === "subagent" && (!requestedAgentId || b.agentId === requestedAgentId),
      );
      if (block) {
        setRemoteMessage(null);
        select({
          id: match.id,
          threadId: match.threadId,
          runId: match.runId,
          agentId: block.agentId,
        });
        setPanel("helper");
        jumpedRef.current = null;
        remoteAttemptedRef.current = null;
        const next = new URLSearchParams(options.searchParams);
        next.delete("helper");
        next.delete("agent");
        options.setSearchParams(next, { replace: true });
      }
      return;
    }
    const fetchHelperDetails = options.rpc?.threads.helperDetails;
    const target = options.groupId
      ? { groupId: options.groupId }
      : options.botId
        ? { botId: options.botId }
        : null;
    if (
      messages &&
      fetchHelperDetails &&
      target &&
      remoteAttemptedRef.current !== requestedHelperId
    ) {
      remoteAttemptedRef.current = requestedHelperId;
      let cancelled = false;
      void fetchHelperDetails({ ...target, messageId: requestedHelperId })
        .then((res) => {
          if (cancelled) return;
          const block = res.message?.blocks.find(
            (b): b is SubagentBlock =>
              b.kind === "subagent" && (!requestedAgentId || b.agentId === requestedAgentId),
          );
          if (res.message && block) {
            setRemoteMessage(res.message);
            select({
              id: res.message.id,
              threadId: res.message.threadId,
              runId: res.message.runId,
              agentId: block.agentId,
            });
            setPanel("helper");
            const next = new URLSearchParams(options.searchParams);
            next.delete("helper");
            next.delete("agent");
            options.setSearchParams?.(next, { replace: true });
            return;
          }
          if (jumpedRef.current !== requestedHelperId) {
            jumpedRef.current = requestedHelperId;
            jump(requestedHelperId);
          }
        })
        .catch(() => {
          if (cancelled) return;
          if (jumpedRef.current !== requestedHelperId) {
            jumpedRef.current = requestedHelperId;
            jump(requestedHelperId);
          }
        });
      return () => {
        cancelled = true;
        if (remoteAttemptedRef.current === requestedHelperId) {
          remoteAttemptedRef.current = null;
        }
      };
    }
    if (messages && !fetchHelperDetails && jumpedRef.current !== requestedHelperId) {
      jumpedRef.current = requestedHelperId;
      jump(requestedHelperId);
    }
  }, [
    requestedHelperId,
    requestedAgentId,
    messages,
    options?.botId,
    options?.groupId,
    options?.rpc,
    options?.searchParams,
    options?.setSearchParams,
    jump,
    setPanel,
  ]);

  const effectiveMessages = useMemo(() => {
    if (!remoteMessage) return messages;
    if (!messages) return [remoteMessage];
    if (messages.some((m) => m.id === remoteMessage.id)) return messages;
    return [...messages, remoteMessage];
  }, [messages, remoteMessage]);

  const selectedMessage =
    panel === "helper" && effectiveMessages && selection
      ? selectedHelperMessage(effectiveMessages, selection)
      : undefined;
  const selected =
    panel === "helper" && effectiveMessages && selection
      ? selectedHelper(effectiveMessages, selection)
      : undefined;
  const context = useMemo(
    () => ({
      selected,
      toggle: ({ id, threadId, runId }: ThreadMessage, block: SubagentBlock) => {
        if (selected === block) {
          setPanel(null);
          return;
        }
        setRemoteMessage(null);
        select({ id, threadId, runId, agentId: block.agentId });
        setPanel("helper");
      },
    }),
    [selected, setPanel],
  );
  const sourceMessageId = selectedMessage?.id ?? selection?.id;
  return {
    context,
    panel: selected ? (
      <HelperPanel
        key={sourceMessageId ?? selection?.agentId}
        block={selected}
        botId={options?.botId ?? selectedMessage?.botId}
        groupId={options?.groupId}
        sourceMessageId={sourceMessageId}
        rpc={options?.rpc}
        close={() => setPanel(null)}
        showFiles={(id) => {
          setPanel(null);
          jump(id);
        }}
      />
    ) : null,
  };
}

export function HelperPanel({
  block,
  botId,
  groupId,
  sourceMessageId,
  rpc,
  close,
  showFiles,
}: {
  block: SubagentBlock;
  botId?: string;
  groupId?: string;
  sourceMessageId?: string;
  rpc?: HelperPanelRpc;
  close: () => void;
  showFiles: (id: string) => void;
}) {
  const { t } = useLingui();
  const { filesMessageId } = block;
  const [steerText, setSteerText] = useState("");
  const [action, setAction] = useState<"idle" | "steer" | "interrupt" | "stop">("idle");
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const isSavedHelper = Boolean(sourceMessageId && !sourceMessageId.startsWith("subagent:"));
  const canControl = Boolean(
    block.status === "running" && isSavedHelper && rpc && (botId || groupId),
  );
  const busy = action !== "idle";
  const target = groupId ? { groupId } : { botId: botId! };

  const errorMessage = (error: unknown, fallback: string) =>
    error instanceof Error && error.message.trim() ? error.message : fallback;

  const handleSteerSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = steerText.trim();
    if (!trimmed || !canControl || !rpc || !sourceMessageId || busy) return;
    setAction("steer");
    setActionError(null);
    setActionNotice(null);
    try {
      await rpc.threads.send({
        ...target,
        text: trimmed,
        replyToMessageId: sourceMessageId,
        helperReply: true,
      });
      setSteerText("");
      setActionNotice(t`Steering note sent.`);
    } catch (error) {
      setActionError(errorMessage(error, t`Could not send steering note.`));
    } finally {
      setAction("idle");
    }
  };

  const handleInterrupt = async () => {
    if (!canControl || !rpc || !sourceMessageId || busy) return;
    setAction("interrupt");
    setActionError(null);
    setActionNotice(null);
    try {
      await rpc.threads.send({
        ...target,
        text: SOFT_INTERRUPT_HELPER_MESSAGE,
        replyToMessageId: sourceMessageId,
        helperReply: true,
      });
      setActionNotice(t`Interrupt sent. Helper asked to pause and summarize.`);
    } catch (error) {
      setActionError(errorMessage(error, t`Could not interrupt helper.`));
    } finally {
      setAction("idle");
    }
  };

  const handleStop = async () => {
    if (!canControl || !rpc || !sourceMessageId || busy) return;
    setAction("stop");
    setActionError(null);
    setActionNotice(null);
    try {
      await rpc.threads.stopHelper({
        ...target,
        messageId: sourceMessageId,
      });
    } catch (error) {
      setActionError(errorMessage(error, t`Could not stop helper.`));
    } finally {
      setAction("idle");
    }
  };

  return (
    <section id="helper-panel" data-testid="helper-panel" className="flex flex-col gap-3">
      <ChatPanelHeader closeLabel={t`Close panel`} onClose={close}>
        <span className="truncate" dir="auto">
          {block.name}
        </span>
        <HelperStatus block={block} />
      </ChatPanelHeader>
      {canControl ? (
        <div
          data-testid="helper-controls"
          className="flex flex-wrap items-center gap-2 border-b border-border pb-3"
        >
          <IconTooltip
            label={t`Soft interrupt: sends a steering note asking the helper to pause after its current step and summarize progress`}
          >
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="helper-interrupt-button"
              disabled={busy}
              onClick={() => void handleInterrupt()}
            >
              <Hand aria-hidden className="size-3.5" />
              <Trans>Interrupt</Trans>
            </Button>
          </IconTooltip>
          <IconTooltip label={t`Hard stop: cancels this helper run immediately`}>
            <Button
              type="button"
              variant="destructive-ghost"
              size="sm"
              data-testid="helper-stop-button"
              disabled={busy}
              onClick={() => void handleStop()}
            >
              <Square aria-hidden className="size-3 fill-current" />
              <Trans>Stop</Trans>
            </Button>
          </IconTooltip>
        </div>
      ) : null}
      <HelperDetails block={block} />
      {canControl ? (
        <form
          data-testid="helper-steer-form"
          onSubmit={(event) => void handleSteerSubmit(event)}
          className="mt-2 flex flex-col gap-1.5 border-t border-border pt-3"
        >
          <Field className="gap-1.5">
            <FieldLabel htmlFor="helper-steer-input" className="text-label text-muted-foreground">
              <Trans>Steer helper</Trans>
            </FieldLabel>
            <div className="flex items-center gap-2">
              <Input
                id="helper-steer-input"
                data-testid="helper-steer-input"
                type="text"
                value={steerText}
                disabled={busy}
                placeholder={t`Send steering instructions…`}
                onChange={(event) => {
                  setSteerText(event.target.value);
                  if (actionError) setActionError(null);
                }}
                className="min-w-0 flex-1"
              />
              <Button
                type="submit"
                size="sm"
                data-testid="helper-steer-submit"
                disabled={busy || !steerText.trim()}
              >
                <Send aria-hidden className="size-3.5" />
                <Trans>Steer</Trans>
              </Button>
            </div>
          </Field>
          {actionError ? (
            <div data-testid="helper-steer-error">
              <Notice tone="error">{actionError}</Notice>
            </div>
          ) : actionNotice ? (
            <p data-testid="helper-steer-notice" className="text-caption text-muted-foreground">
              {actionNotice}
            </p>
          ) : null}
        </form>
      ) : null}
      {filesMessageId ? (
        <Button
          className="mt-1 self-start"
          variant="ghost"
          size="sm"
          onClick={() => showFiles(filesMessageId)}
        >
          <FileText aria-hidden className="size-4" />
          <Trans>View files in chat</Trans>
        </Button>
      ) : null}
    </section>
  );
}
