import type { Bot, Me } from "@rakazo/contracts";
import type { ComponentProps, Dispatch, SetStateAction } from "react";
import { BotUsageLine } from "./bots/bot-usage-line";
import { ComputerPanel } from "./computers/computer-panel";
import { ShellSidePanel } from "./side-panel";

type SidePanelProps = ComponentProps<typeof ShellSidePanel>;
type ComputerPanelProps = ComponentProps<typeof ComputerPanel>;

export function ShellSidePanelHost({
  rpc,
  sideChat,
  helperPanel,
  panel,
  setPanel,
  active,
  activeGroup,
  bots,
  groups,
  setBots,
  setGroups,
  navigate,
  refreshBots,
  refreshGroupThread,
  discardChatAttachments,
  onCoversChat,
  onOverlays,
  computerOpen,
  vpn,
  computer,
  computerPanelProps,
  screenDockActive,
  isMobileSidebar,
  bootstrapMe,
  setBootstrapMe,
  holdComputerRecovery,
  openComputerSettings,
  routineList,
  routineEditorProps,
  openBot,
  onConnectModelProvider,
  modelFocusRequest,
  onClearBot,
}: {
  rpc: SidePanelProps["rpc"];
  sideChat: SidePanelProps["sideChat"];
  helperPanel: SidePanelProps["helperPanel"];
  panel: SidePanelProps["panel"];
  setPanel: SidePanelProps["setPanel"];
  active: SidePanelProps["active"];
  activeGroup: SidePanelProps["activeGroup"];
  bots: SidePanelProps["bots"];
  groups: SidePanelProps["groups"];
  setBots: SidePanelProps["setBots"];
  setGroups: SidePanelProps["setGroups"];
  navigate: SidePanelProps["navigate"];
  refreshBots: SidePanelProps["refreshBots"];
  refreshGroupThread: SidePanelProps["refreshGroupThread"];
  discardChatAttachments: SidePanelProps["discardChatAttachments"];
  onCoversChat: SidePanelProps["onCoversChat"];
  onOverlays: SidePanelProps["onOverlays"];
  computerOpen: boolean;
  vpn: SidePanelProps["vpn"];
  computer: ComponentProps<typeof BotUsageLine>["computer"];
  computerPanelProps: (
    bot: Bot,
  ) => Omit<
    ComputerPanelProps,
    "onRecovered" | "onOpenComputerSettings" | "shownAbove" | "sandboxProvider"
  >;
  screenDockActive: boolean;
  isMobileSidebar: boolean;
  bootstrapMe: Me | null | undefined;
  setBootstrapMe: Dispatch<SetStateAction<Me | null | undefined>>;
  holdComputerRecovery: () => void;
  openComputerSettings: () => void;
  routineList: SidePanelProps["routineList"];
  routineEditorProps: SidePanelProps["routineEditorProps"];
  openBot: SidePanelProps["openBot"];
  onConnectModelProvider: SidePanelProps["onConnectModelProvider"];
  modelFocusRequest: SidePanelProps["modelFocusRequest"];
  onClearBot: SidePanelProps["onClearBot"];
}) {
  return (
    <ShellSidePanel
      rpc={rpc}
      sideChat={sideChat}
      helperPanel={helperPanel}
      panel={panel}
      setPanel={setPanel}
      active={active}
      activeGroup={activeGroup}
      bots={bots}
      groups={groups}
      setBots={setBots}
      setGroups={setGroups}
      navigate={navigate}
      refreshBots={refreshBots}
      refreshGroupThread={refreshGroupThread}
      discardChatAttachments={discardChatAttachments}
      onCoversChat={onCoversChat}
      onOverlays={onOverlays}
      computerOpen={computerOpen}
      vpn={vpn}
      computerHost={active && computer?.botId === active.id ? computer.host : undefined}
      computerStatus={active && computer?.botId === active.id ? computer : undefined}
      computerUsage={active ? <BotUsageLine botId={active.id} computer={computer} /> : null}
      computerPanel={
        active ? (
          <ComputerPanel
            {...computerPanelProps(active)}
            shownAbove={screenDockActive && !isMobileSidebar}
            sandboxProvider={bootstrapMe?.sandboxProvider}
            onRecovered={(sandboxProvider) => {
              setBootstrapMe((prev) => (prev ? { ...prev, sandboxProvider } : prev));
              holdComputerRecovery();
            }}
            onOpenComputerSettings={
              bootstrapMe?.computerSettingsEnabled === true ? openComputerSettings : undefined
            }
          />
        ) : null
      }
      routineList={routineList}
      routineEditorProps={routineEditorProps}
      openBot={openBot}
      onConnectModelProvider={onConnectModelProvider}
      modelFocusRequest={modelFocusRequest}
      onClearBot={onClearBot}
    />
  );
}
