import { THREAD_MESSAGE_TEXT_MAX_LENGTH } from "@rakazo/contracts";

export type EditMessageTarget = { groupId: string } | { botId: string; sideThreadId?: string };

export function editMessageDraftState(initialText: string, draft: string) {
  const trimmed = draft.trim();
  const canSave =
    trimmed.length > 0 &&
    trimmed.length <= THREAD_MESSAGE_TEXT_MAX_LENGTH &&
    trimmed !== initialText;
  return { trimmed, canSave };
}

export function buildEditMessageInput(target: EditMessageTarget, messageId: string, draft: string) {
  return {
    ...target,
    messageId,
    text: draft.trim(),
  };
}
