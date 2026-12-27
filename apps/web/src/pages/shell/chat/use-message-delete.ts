import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { ThreadMessage, ThreadSnapshot } from "@rakazo/contracts";
import { canDeleteMessage } from "@rakazo/core";
import { toast } from "@rakazo/ui-web";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { createSpaceRpc } from "../../../lib/query/rpc";
import { useEventListener } from "../../../lib/use-event-listener";

type PendingMessageDelete = {
  ids: string[];
  kind: "single" | "turn" | "selected";
};

/**
 * Manages single-message, turn-pair, and multi-select message deletion in a web chat.
 */
export function useMessageDelete({
  rpc,
  target,
  threadKey,
  messages,
  canEditChat,
  meId,
  updateSnapshot,
  replyTargetId,
  clearReplyTarget,
}: {
  rpc: ReturnType<typeof createSpaceRpc>;
  target: { botId: string; sideThreadId?: string } | { groupId: string } | undefined;
  threadKey: string | undefined;
  messages: readonly ThreadMessage[];
  canEditChat: boolean;
  meId?: string;
  updateSnapshot: (update: (prev: ThreadSnapshot | null) => ThreadSnapshot | null) => void;
  replyTargetId?: string;
  clearReplyTarget?: () => void;
}) {
  const { t } = useLingui();
  const [selectionState, setSelectionState] = useState<{
    threadKey: string | undefined;
    ids: ReadonlySet<string>;
  } | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PendingMessageDelete | null>(null);
  const [deleting, setDeleting] = useState(false);

  const selectedIds =
    selectionState && selectionState.threadKey === threadKey ? selectionState.ids : null;

  useEffect(() => {
    setSelectionState(null);
    setPendingDelete(null);
  }, [threadKey]);

  const deletableSelectedIds = useMemo(() => {
    if (!selectedIds) return [];
    return messages
      .filter(
        (message) =>
          selectedIds.has(message.id) && canDeleteMessage(message, { canEditChat, meId }),
      )
      .map((message) => message.id);
  }, [selectedIds, messages, canEditChat, meId]);

  const cancelSelection = useCallback(() => setSelectionState(null), []);

  useEventListener(
    selectedIds && !pendingDelete && typeof document !== "undefined" ? document : null,
    "keydown",
    (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        cancelSelection();
      }
    },
  );

  const startSelection = useCallback(
    (message: ThreadMessage) => {
      if (!canDeleteMessage(message, { canEditChat, meId })) return;
      setSelectionState((current) =>
        current && current.threadKey === threadKey
          ? { threadKey, ids: new Set(current.ids).add(message.id) }
          : { threadKey, ids: new Set([message.id]) },
      );
    },
    [threadKey, canEditChat, meId],
  );

  const toggleSelection = useCallback(
    (message: ThreadMessage) => {
      if (!canDeleteMessage(message, { canEditChat, meId })) return;
      setSelectionState((current) => {
        if (!current || current.threadKey !== threadKey) return current;
        const next = new Set(current.ids);
        if (!next.delete(message.id)) next.add(message.id);
        return { threadKey, ids: next };
      });
    },
    [threadKey, canEditChat, meId],
  );

  const requestDeleteSingle = useCallback((message: ThreadMessage) => {
    setPendingDelete({ ids: [message.id], kind: "single" });
  }, []);

  const requestDeleteTurn = useCallback((ids: string[]) => {
    if (ids.length === 0) return;
    setPendingDelete({ ids, kind: ids.length === 1 ? "single" : "turn" });
  }, []);

  const requestDeleteSelected = useCallback(() => {
    if (deletableSelectedIds.length === 0) return;
    setPendingDelete({ ids: deletableSelectedIds, kind: "selected" });
  }, [deletableSelectedIds]);

  const cancelDelete = useCallback(() => {
    if (!deleting) setPendingDelete(null);
  }, [deleting]);

  const confirmDelete = useCallback(async () => {
    if (!pendingDelete || !target || pendingDelete.ids.length === 0 || deleting) return;
    setDeleting(true);
    try {
      const { ids, kind } = pendingDelete;
      const result =
        ids.length === 1
          ? await rpc.threads.deleteMessage({ ...target, messageId: ids[0]! })
          : await rpc.threads.deleteMessages({ ...target, messageIds: ids });
      const deletedSet = new Set(result.deletedIds.length > 0 ? result.deletedIds : ids);
      updateSnapshot((prev) =>
        prev
          ? {
              ...prev,
              messages: prev.messages
                .filter((message) => !deletedSet.has(message.id))
                .map((message) =>
                  message.replyToMessageId && deletedSet.has(message.replyToMessageId)
                    ? { ...message, replyToMessageId: undefined, replyPreview: null }
                    : message,
                ),
            }
          : prev,
      );
      if (replyTargetId && deletedSet.has(replyTargetId)) clearReplyTarget?.();
      setPendingDelete(null);
      if (kind === "selected") setSelectionState(null);
    } catch {
      toast.error(t`Could not delete message`);
    } finally {
      setDeleting(false);
    }
  }, [pendingDelete, target, deleting, rpc, updateSnapshot, replyTargetId, clearReplyTarget, t]);

  const dialogCopy = useMemo(() => {
    if (!pendingDelete) return null;
    const count = pendingDelete.ids.length;
    if (pendingDelete.kind === "turn") {
      return {
        title: t`Delete turn?`,
        description: t`This permanently removes ${plural(count, {
          one: "# message",
          other: "# messages",
        })} in this turn from the conversation and future context.`,
        confirmLabel: t`Delete turn`,
      };
    }
    if (pendingDelete.kind === "selected" && count > 1) {
      return {
        title: t`Delete ${plural(count, { one: "# message", other: "# messages" })}?`,
        description: t`This permanently removes the selected messages from the conversation and future context.`,
        confirmLabel: t`Delete`,
      };
    }
    return {
      title: t`Delete message?`,
      description: t`This permanently removes the message from the conversation and future context.`,
      confirmLabel: t`Delete`,
    };
  }, [pendingDelete, t]);

  return {
    selectedIds,
    selectedCount: deletableSelectedIds.length,
    startSelection,
    toggleSelection,
    cancelSelection,
    requestDeleteSingle,
    requestDeleteTurn,
    requestDeleteSelected,
    pendingDelete,
    dialogCopy,
    deleting,
    confirmDelete,
    cancelDelete,
  };
}
