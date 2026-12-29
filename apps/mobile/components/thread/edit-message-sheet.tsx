import { useLingui } from "@lingui/react/macro";
import type { MessageBlock } from "@rakazo/contracts";
import { THREAD_MESSAGE_TEXT_MAX_LENGTH } from "@rakazo/contracts";
import { editableMessageText } from "@rakazo/core";
import { typeScale } from "@rakazo/ui-tokens";
import { useState } from "react";
import { Alert, TextInput } from "react-native";
import type { MobileMessage } from "../../lib/api/mobile-types";
import { errorText } from "../../lib/api/user-error";
import type { EditMessageTarget } from "../../lib/messages/message-edit";
import { buildEditMessageInput, editMessageDraftState } from "../../lib/messages/message-edit";
import { useMobileTokens } from "../../lib/native/native";
import { useSave } from "../../lib/query/query";
import { FormModalSheet } from "../native/form-modal-sheet";

export function EditMessageSheet({
  message,
  target,
  onSaved,
  onClose,
}: {
  message: MobileMessage | null;
  target: EditMessageTarget | undefined;
  onSaved: (messageId: string, result: { blocks: MessageBlock[]; editedAt: string }) => void;
  onClose: () => void;
}) {
  if (!message || !target) return null;
  return (
    <EditMessageSheetContent
      key={message.id}
      message={message}
      target={target}
      onSaved={onSaved}
      onClose={onClose}
    />
  );
}

function EditMessageSheetContent({
  message,
  target,
  onSaved,
  onClose,
}: {
  message: MobileMessage;
  target: EditMessageTarget;
  onSaved: (messageId: string, result: { blocks: MessageBlock[]; editedAt: string }) => void;
  onClose: () => void;
}) {
  const tokens = useMobileTokens();
  const { t } = useLingui();
  const initialText = editableMessageText(message);
  const [draft, setDraft] = useState(initialText);
  const { trimmed, canSave } = editMessageDraftState(initialText, draft);

  const editMessageSave = useSave<
    { messageId: string; text: string },
    { ok: true; editedAt: string; blocks: MessageBlock[] }
  >({
    save: ({ messageId, text }, send) =>
      send("threads/editMessage", buildEditMessageInput(target, messageId, text)),
    onSaved: (result, { messageId }) => {
      onSaved(messageId, { blocks: result.blocks, editedAt: result.editedAt });
    },
    onFailed: (error) => Alert.alert(t`Could not edit message`, errorText(error, t`Try again.`)),
  });

  return (
    <FormModalSheet
      title={t`Edit message`}
      confirmLabel={t`Save`}
      canConfirm={canSave}
      busy={editMessageSave.pending}
      onClose={onClose}
      onConfirm={() => {
        if (!canSave) return;
        editMessageSave.run({ messageId: message.id, text: trimmed });
      }}
      automaticallyAdjustKeyboardInsets
      sheetStyle={{ backgroundColor: tokens.background }}
      contentContainerStyle={{ paddingHorizontal: 20 }}
    >
      <TextInput
        autoFocus
        multiline
        editable={!editMessageSave.pending}
        maxLength={THREAD_MESSAGE_TEXT_MAX_LENGTH}
        value={draft}
        onChangeText={setDraft}
        accessibilityLabel={t`Edit message`}
        placeholder={t`Message…`}
        placeholderTextColor={tokens.mutedForeground}
        style={{
          ...typeScale.body,
          color: tokens.foreground,
          minHeight: 120,
          padding: 0,
          textAlignVertical: "top",
        }}
      />
    </FormModalSheet>
  );
}
