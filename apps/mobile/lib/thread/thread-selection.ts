import { copyableMessagesText } from "@rakazo/core";
import * as Clipboard from "expo-clipboard";
import { useCallback, useEffect, useState } from "react";
import { BackHandler, Keyboard } from "react-native";
import type { MobileMessage } from "../api/mobile-types";
import { canSelectMessage, selectedMessages, toggleSelected } from "../messages/message-selection";
import { hapticSuccess } from "../native/haptics";

/**
 * The chat's multi-select mode: which messages are chosen (null while not selecting) for copying
 * or deleting together, oldest first.
 */
export function useThreadSelection({
  threadKey,
  focused,
  messages,
  canDeleteMessage,
}: {
  threadKey: string | undefined;
  focused: boolean;
  messages: readonly MobileMessage[];
  canDeleteMessage?: (message: MobileMessage) => boolean;
}) {
  const [state, setState] = useState<{
    threadKey: string | undefined;
    ids: ReadonlySet<string>;
  } | null>(null);
  // A selection belongs to the chat it was made in.
  const ids = state && state.threadKey === threadKey ? state.ids : null;
  const selecting = ids !== null;
  const isSelectable = useCallback(
    (message: MobileMessage) => canSelectMessage(message) || Boolean(canDeleteMessage?.(message)),
    [canDeleteMessage],
  );
  const chosen = ids
    ? messages.filter((message) => ids.has(message.id) && isSelectable(message))
    : [];
  const copyableChosen = selectedMessages(messages, ids);
  const deletableIds = canDeleteMessage
    ? chosen.filter((message) => canDeleteMessage(message)).map((message) => message.id)
    : [];

  useEffect(() => setState(null), [threadKey]);

  const cancel = useCallback(() => setState(null), []);
  const start = useCallback(
    (message: MobileMessage) => {
      if (!isSelectable(message)) return;
      Keyboard.dismiss();
      setState((current) =>
        current && current.threadKey === threadKey
          ? { threadKey, ids: new Set(current.ids).add(message.id) }
          : { threadKey, ids: new Set([message.id]) },
      );
    },
    [threadKey, isSelectable],
  );
  const toggle = useCallback(
    (message: MobileMessage) => {
      if (!isSelectable(message)) return;
      setState((current) =>
        current && current.threadKey === threadKey
          ? { threadKey, ids: toggleSelected(current.ids, message.id) }
          : current,
      );
    },
    [threadKey, isSelectable],
  );

  // Only the focused chat answers Back, so a screen opened over it still closes first.
  useEffect(() => {
    if (!selecting || !focused) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      cancel();
      return true;
    });
    return () => subscription.remove();
  }, [selecting, focused, cancel]);

  const copy = useCallback(async () => {
    const text = copyableMessagesText(copyableChosen);
    if (!text) return;
    let written = false;
    try {
      written = await Clipboard.setStringAsync(text);
    } catch (error) {
      // Handled with a refusal below: the selection stays, so the person can try again.
      console.warn("Clipboard write failed", error);
    }
    if (!written) return;
    hapticSuccess();
    // Only the selection that was copied ends; one started or changed during the write stays.
    setState((current) => (current?.ids === ids ? null : current));
  }, [copyableChosen, ids]);

  return {
    ids,
    count: chosen.length,
    canCopy: copyableChosen.length > 0,
    deletableIds,
    start,
    toggle,
    cancel,
    copy,
  };
}
