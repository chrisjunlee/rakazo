import { Suspense } from "react";
import { lazyComponent } from "../../../lib/platform/preload-recovery";
import type { createSpaceRpc } from "../../../lib/query/rpc";
import type { BulkCompletionOptions } from "./bulk/bulk-dialog-shared";
import type { BulkBotTarget } from "./bulk-bot-actions";

const BulkChangeModelDialog = lazyComponent(() =>
  import("./bulk/bulk-change-model-dialog").then((module) => module.BulkChangeModelDialog),
);
const BulkConfirmDialog = lazyComponent(() =>
  import("./bulk/bulk-confirm-dialog").then((module) => module.BulkConfirmDialog),
);
const BulkSendPromptDialog = lazyComponent(() =>
  import("./bulk/bulk-send-prompt-dialog").then((module) => module.BulkSendPromptDialog),
);

export type { BulkCompletionOptions };

export type BulkDialogState =
  | { kind: "model"; bots: BulkBotTarget[] }
  | { kind: "prompt"; bots: BulkBotTarget[] }
  | { kind: "archive"; bots: BulkBotTarget[] }
  | { kind: "delete"; bots: BulkBotTarget[] }
  | null;

/** Renders whichever bulk action dialog is open from the sidebar context menu. */
export function BulkDialogsHost({
  dialog,
  activeSpaceId,
  voiceTranscribe,
  rpc,
  onClose,
  onCompleted,
}: {
  dialog: BulkDialogState;
  activeSpaceId?: string;
  voiceTranscribe?: boolean;
  rpc: ReturnType<typeof createSpaceRpc>;
  onClose: () => void;
  onCompleted: (options?: BulkCompletionOptions) => Promise<void>;
}) {
  return (
    <Suspense fallback={null}>
      {dialog?.kind === "model" ? (
        <BulkChangeModelDialog
          bots={dialog.bots}
          activeSpaceId={activeSpaceId}
          rpc={rpc}
          onClose={onClose}
          onCompleted={onCompleted}
        />
      ) : dialog?.kind === "prompt" ? (
        <BulkSendPromptDialog
          bots={dialog.bots}
          rpc={rpc}
          voiceTranscribe={voiceTranscribe}
          onClose={onClose}
          onCompleted={onCompleted}
        />
      ) : dialog ? (
        <BulkConfirmDialog
          kind={dialog.kind}
          bots={dialog.bots}
          rpc={rpc}
          onClose={onClose}
          onCompleted={onCompleted}
        />
      ) : null}
    </Suspense>
  );
}
