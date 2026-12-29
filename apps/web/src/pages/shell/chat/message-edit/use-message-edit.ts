import { useLingui } from "@lingui/react/macro";
import type { ThreadMessage, ThreadSnapshot } from "@rakazo/contracts";
import { canEditMessage, editableMessageText } from "@rakazo/core";
import { toast } from "@rakazo/ui-web";
import { useCallback, useEffect, useState } from "react";
import type { createSpaceRpc } from "../../../../lib/query/rpc";
import { errorText } from "../../../../lib/query/user-error";

/**
 * Manages inline editing state and persistence for user messages in a web chat.
 */
export function useMessageEdit({
  rpc,
  target,
  threadKey,
  canEditChat,
  meId,
  updateSnapshot,
}: {
  rpc: ReturnType<typeof createSpaceRpc>;
  target: { botId: string; sideThreadId?: string } | { groupId: string } | undefined;
  threadKey: string | undefined;
  canEditChat: boolean;
  meId?: string;
  updateSnapshot: (update: (prev: ThreadSnapshot | null) => ThreadSnapshot | null) => void;
}) {
  const { t } = useLingui();
  const [editState, setEditState] = useState<{
    threadKey: string | undefined;
    messageId: string;
  } | null>(null);
  const [updating, setUpdating] = useState(false);

  const editingMessageId =
    editState && editState.threadKey === threadKey ? editState.messageId : null;

  useEffect(() => {
    setEditState(null);
  }, [threadKey]);

  const startEdit = useCallback(
    (message: ThreadMessage) => {
      if (updating || !canEditMessage(message, { canEditChat, meId })) return;
      setEditState({ threadKey, messageId: message.id });
    },
    [updating, canEditChat, meId, threadKey],
  );

  const cancelEdit = useCallback(() => {
    if (!updating) setEditState(null);
  }, [updating]);

  const saveEdit = useCallback(
    async (message: ThreadMessage, nextText: string): Promise<boolean> => {
      if (updating || !target) return false;
      const trimmed = nextText.trim();
      if (!trimmed || trimmed === editableMessageText(message)) {
        setEditState(null);
        return false;
      }
      setUpdating(true);
      try {
        const result = await rpc.threads.editMessage({
          ...target,
          messageId: message.id,
          text: trimmed,
        });
        updateSnapshot((prev) =>
          prev
            ? {
                ...prev,
                messages: prev.messages.map((item) =>
                  item.id === message.id
                    ? { ...item, blocks: result.blocks, editedAt: result.editedAt }
                    : item,
                ),
              }
            : prev,
        );
        setEditState((current) => (current && current.messageId === message.id ? null : current));
        return true;
      } catch (error) {
        toast.error(errorText(error, t`Couldn't save your edit.`));
        return false;
      } finally {
        setUpdating(false);
      }
    },
    [updating, target, rpc, updateSnapshot, t],
  );

  return {
    editingMessageId,
    saving: updating,
    startEdit,
    cancelEdit,
    saveEdit,
  };
}
