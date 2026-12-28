import type { ComponentProps, ReactNode } from "react";
import { Suspense } from "react";
import { lazyComponent } from "../../lib/platform/preload-recovery";
import { NewBotPrompt } from "./bots/new-bot-prompt";
import { ChatColumn } from "./chat/chat-column";
import { ChatHeader } from "./chat/chat-header";
import { HelperDetailsContext } from "./chat/helper-details";
import { Transcript } from "./chat/transcript";
import { ChatComposerArea } from "./composer/chat-composer-area";
import type { DockedScreen as DockedScreenComponent } from "./DockedScreen";
import type { MultiviewWorkspace as MultiviewWorkspaceComponent } from "./multiview/MultiviewWorkspace";

const LazyMultiviewWorkspace = lazyComponent(() =>
  import("./multiview/MultiviewWorkspace").then((module) => module.MultiviewWorkspace),
);
const LazyDockedScreen = lazyComponent(() =>
  import("./DockedScreen").then((module) => module.DockedScreen),
);

export function ShellWorkspaceBody({
  multiviewOpen,
  multiviewProps,
  chatColumnProps,
  chatHeaderProps,
  dockedScreenProps,
  composerProps,
  selectionBar,
  showNewBotPrompt,
  onNewBot,
  screenDockActive,
  helperContext,
  transcriptKey,
  transcriptProps,
}: {
  multiviewOpen: boolean;
  multiviewProps: ComponentProps<typeof MultiviewWorkspaceComponent>;
  chatColumnProps: Omit<ComponentProps<typeof ChatColumn>, "header" | "composer" | "children">;
  chatHeaderProps: ComponentProps<typeof ChatHeader>;
  dockedScreenProps: ComponentProps<typeof DockedScreenComponent> | null;
  composerProps: ComponentProps<typeof ChatComposerArea>;
  selectionBar?: ReactNode;
  showNewBotPrompt: boolean;
  onNewBot: () => void;
  screenDockActive: boolean;
  helperContext: ComponentProps<typeof HelperDetailsContext>["value"];
  transcriptKey: string | undefined;
  transcriptProps: ComponentProps<typeof Transcript>;
}) {
  if (multiviewOpen) {
    return (
      <Suspense fallback={null}>
        <LazyMultiviewWorkspace {...multiviewProps} />
      </Suspense>
    );
  }

  return (
    <ChatColumn
      {...chatColumnProps}
      header={
        <>
          <ChatHeader {...chatHeaderProps} />
          {dockedScreenProps ? (
            <Suspense fallback={null}>
              <LazyDockedScreen {...dockedScreenProps} />
            </Suspense>
          ) : null}
        </>
      }
      composer={selectionBar ?? <ChatComposerArea {...composerProps} />}
    >
      {showNewBotPrompt ? (
        <NewBotPrompt onCreate={onNewBot} />
      ) : (
        <div className={`flex min-h-0 min-w-0 flex-1 flex-col ${screenDockActive ? "-mt-20" : ""}`}>
          <HelperDetailsContext value={helperContext}>
            <Transcript key={transcriptKey} {...transcriptProps} />
          </HelperDetailsContext>
        </div>
      )}
    </ChatColumn>
  );
}
