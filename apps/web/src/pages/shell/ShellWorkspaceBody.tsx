import { Trans } from "@lingui/react/macro";
import { Button } from "@rakazo/ui-web";
import { Plus } from "lucide-react";
import type { ComponentProps } from "react";
import { ChatColumn } from "./chat/chat-column";
import { ChatHeader } from "./chat/chat-header";
import { Transcript } from "./chat/transcript";
import { ChatComposerArea } from "./composer/chat-composer-area";
import { DockedScreen } from "./DockedScreen";
import { MultiviewWorkspace } from "./multiview/MultiviewWorkspace";

export function ShellWorkspaceBody({
  multiviewOpen,
  multiviewProps,
  chatColumnProps,
  chatHeaderProps,
  dockedScreenProps,
  composerProps,
  showNewBotPrompt,
  onNewBot,
  screenDockActive,
  transcriptProps,
}: {
  multiviewOpen: boolean;
  multiviewProps: ComponentProps<typeof MultiviewWorkspace>;
  chatColumnProps: Omit<ComponentProps<typeof ChatColumn>, "header" | "composer" | "children">;
  chatHeaderProps: ComponentProps<typeof ChatHeader>;
  dockedScreenProps: ComponentProps<typeof DockedScreen> | null;
  composerProps: ComponentProps<typeof ChatComposerArea>;
  showNewBotPrompt: boolean;
  onNewBot: () => void;
  screenDockActive: boolean;
  transcriptProps: ComponentProps<typeof Transcript>;
}) {
  if (multiviewOpen) {
    return <MultiviewWorkspace {...multiviewProps} />;
  }

  return (
    <ChatColumn
      {...chatColumnProps}
      header={
        <>
          <ChatHeader {...chatHeaderProps} />
          {dockedScreenProps ? <DockedScreen {...dockedScreenProps} /> : null}
        </>
      }
      composer={<ChatComposerArea {...composerProps} />}
    >
      {showNewBotPrompt ? (
        <div className="grid flex-1 place-items-center">
          <Button onClick={onNewBot}>
            <Plus size={16} aria-hidden="true" />
            <Trans>New bot</Trans>
          </Button>
        </div>
      ) : (
        <div className={`flex min-h-0 min-w-0 flex-1 flex-col ${screenDockActive ? "-mt-20" : ""}`}>
          <Transcript {...transcriptProps} />
        </div>
      )}
    </ChatColumn>
  );
}
