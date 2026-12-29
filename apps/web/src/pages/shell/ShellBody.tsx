import type { Bot, Me, ThreadMessage, ThreadSnapshot } from "@rakazo/contracts";
import { shownBotThreadId } from "@rakazo/core";
import type { ComponentProps, Dispatch, SetStateAction } from "react";
import { useCallback, useMemo } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { CallCard } from "../../components/call/CallCard";
import { LazyIncomingCall } from "../../components/call/LazyIncomingCall";
import { ComputerUpdateProgress } from "../../components/computers/ComputerUpdateProgress";
import { PageViewHost } from "../../components/pages/PageViewHost";
import { desktopBridge } from "../../lib/platform/desktop";
import { multiviewOpenPreference } from "../../lib/preferences/multiview-pref";
import { screenDockPreference } from "../../lib/screen-dock";
import { useMessageEdit } from "./chat/message-edit/use-message-edit";
import { MessageSelectionBar } from "./chat/message-selection-bar";
import { useMessageDelete } from "./chat/use-message-delete";
import { HostComputerPrompt } from "./host-computer-prompt";
import { ShellOverlaysHost } from "./ShellOverlaysHost";
import { ShellSidebarHost } from "./ShellSidebarHost";
import { ShellSidePanelHost } from "./ShellSidePanelHost";
import { ShellWorkspaceBody } from "./ShellWorkspaceBody";
import { isApplePlatform } from "./shell-shortcuts";
import { BotsSidebarLayout } from "./sidebar/sidebar-layout";
import { TimezonePrompt, withSavedTimezone } from "./timezone-prompt";

export function ShellBody({
  userId,
  sidebar,
  computerOpen,
  setComputerOpen,
  shellReady,
  swipeHandlers,
  active,
  activeGroup,
  refreshThread,
  bootstrapMe,
  setBootstrapMe,
  attachSidebarScrollRef,
  isMobileSidebar,
  mobileSidebarOpen,
  setMobileSidebarOpen,
  botsSidebarDensity,
  createMenuOpen,
  setCreateMenuOpen,
  search,
  bots,
  groups,
  collapsedSidebarSections,
  toggleSidebarSection,
  setPanel,
  navigate,
  dialogs,
  chatMenu,
  botSections,
  spaces,
  rosterDrop,
  openSpaceChat,
  openSpaceSettings,
  inGroup,
  multiview,
  composer,
  roster,
  activeSnapshot,
  bulk,
  vpn,
  snoozeNow,
  snooze,
  archivedBots,
  archivedGroups,
  rpc,
  refreshBots,
  footerLogos,
  user,
  openSettings,
  setOverlay,
  orderedVisibleBotIds,
  multiviewOpen,
  toggleMultiview,
  fleetShell,
  helpersByBotId,
  onOpenHelper,
  multiviewSpaceId,
  botsRef,
  queries,
  chatPreferences,
  showToolActivity,
  computerBot,
  openComputer,
  selectBot,
  openBot,
  setBots,
  setGroups,
  read,
  inbox,
  groupId,
  jumpToReplyMessage,
  panelCoversChat,
  findOpen,
  closeFind,
  findInputRef,
  focusComposer,
  voiceStatus,
  voiceCall,
  voice,
  pages,
  pointAsk,
  helper,
  composerOptions,
  onCallBack,
  sideChats,
  paging,
  stopping,
  openApprovalSettings,
  call,
  chatPanelOpen,
  toggleChatPanel,
  screenDockActive,
  screenDockOn,
  computerState,
  computerControls,
  composerRunning,
  enterToSend,
  userBubble,
  modelShortcuts,
  view,
  composerMentionTargets,
  agentSkills,
  refreshAgentSkills,
  openChatSettings,
  setModelFocusRequest,
  showNewBotPrompt,
  thread,
  scrollRequest,
  clearScrollRequest,
  replyToMessage,
  markMessageUnread,
  quoteMessage,
  registerQuoteShortcut,
  refreshActiveThread,
  addSkillRoutine,
  speakingMessageId,
  callHoldsSpeaker,
  speakMessage,
  openImportSetup,
  openAgentImport,
  panel,
  refreshGroupThread,
  setPanelCoversChat,
  setPanelOverlays,
  routineList,
  routineEditorProps,
  modelFocusRequest,
  alive,
  createBot,
  deleteRoutineDialogProps,
  paletteActions,
  overlay,
  activeBotId,
  messagingSurfaceEnabled,
  setFooterLogos,
  openAndRefreshBot,
  settingsSpace,
  settingsSpaceId,
  renameSpace,
  removeSpace,
  leftSpace,
  refetchSession,
  peerConversation,
  setPeerConversation,
  botNames,
  teamVpnChoice,
  setTeamVpnChoice,
  bulkDialog,
  setBulkDialog,
  shortcutsOpen,
  setShortcutsOpen,
  recordingSkill,
  teachBusy,
  sendError,
  stopTeaching,
  stopRun,
  refreshActiveTeaching,
}: {
  userId: string | undefined;
  sidebar: ComponentProps<typeof ShellSidebarHost>["sidebar"] & {
    setCollapsedPref: (collapsed: boolean) => void;
    setCollapsed: (collapsed: boolean) => void;
  };
  computerOpen: boolean;
  setComputerOpen: (open: boolean) => void;
  shellReady: boolean;
  swipeHandlers: Record<string, unknown>;
  active: Bot | undefined;
  activeGroup: ComponentProps<typeof ShellSidePanelHost>["activeGroup"];
  refreshThread: (botId: string) => Promise<unknown>;
  bootstrapMe: Me | null | undefined;
  setBootstrapMe: Dispatch<SetStateAction<Me | null | undefined>>;
  attachSidebarScrollRef: ComponentProps<typeof ShellSidebarHost>["scrollRef"];
  isMobileSidebar: boolean;
  mobileSidebarOpen: boolean;
  setMobileSidebarOpen: ComponentProps<typeof ShellSidebarHost>["setMobileOpen"];
  botsSidebarDensity: ComponentProps<typeof ShellSidebarHost>["density"];
  createMenuOpen: boolean;
  setCreateMenuOpen: ComponentProps<typeof ShellSidebarHost>["setCreateMenuOpen"];
  search: ComponentProps<typeof ShellSidebarHost>["search"];
  bots: Bot[];
  groups: ComponentProps<typeof ShellSidebarHost>["groups"];
  collapsedSidebarSections: ComponentProps<typeof ShellSidebarHost>["collapsedSidebarSections"];
  toggleSidebarSection: ComponentProps<typeof ShellSidebarHost>["toggleSidebarSection"];
  setPanel: ComponentProps<typeof ShellSidebarHost>["setPanel"];
  navigate: ComponentProps<typeof ShellSidebarHost>["navigate"];
  dialogs: ComponentProps<typeof ShellOverlaysHost>["dialogsProps"]["dialogs"];
  chatMenu: ComponentProps<typeof ShellSidebarHost>["chatMenu"];
  botSections: ComponentProps<typeof ShellSidebarHost>["botSections"];
  spaces: ComponentProps<typeof ShellSidebarHost>["spaces"];
  rosterDrop: ComponentProps<typeof ShellSidebarHost>["rosterDrop"];
  openSpaceChat: ComponentProps<typeof ShellSidebarHost>["openSpaceChat"];
  openSpaceSettings: ComponentProps<typeof ShellSidebarHost>["openSpaceSettings"];
  inGroup: boolean;
  multiview: ComponentProps<typeof ShellWorkspaceBody>["multiviewProps"]["tiles"] & {
    highlightedBotIds: ReadonlySet<string>;
  };
  composer: ComponentProps<typeof ShellWorkspaceBody>["composerProps"]["composer"] & {
    dismissedRunErrorIds: ComponentProps<typeof ShellSidebarHost>["dismissedRunErrorIds"];
    displayedRunError: ComponentProps<typeof ShellSidebarHost>["displayedRunError"];
    discardThreadAttachments: ComponentProps<typeof ShellSidePanelHost>["discardChatAttachments"];
    transcriptProps: Record<string, unknown>;
    pointAsk: ComponentProps<typeof ShellWorkspaceBody>["chatColumnProps"]["pointAsk"];
    answerMessage: ComponentProps<typeof ShellWorkspaceBody>["transcriptProps"]["onAnswer"];
    reactToMessage: ComponentProps<typeof ShellWorkspaceBody>["transcriptProps"]["onReact"];
  };
  roster: { reorderRosterBot: ComponentProps<typeof ShellSidebarHost>["reorderRosterBot"] };
  activeSnapshot: ComponentProps<typeof ShellSidebarHost>["activeSnapshot"];
  bulk: ComponentProps<typeof ShellSidebarHost>["bulk"] & { clearSelection: () => void };
  vpn: ComponentProps<typeof ShellOverlaysHost>["vpnPromptsProps"]["vpn"] &
    ComponentProps<typeof ShellWorkspaceBody>["chatHeaderProps"]["vpn"];
  snoozeNow: number;
  snooze: ComponentProps<typeof ShellSidebarHost>["snooze"];
  archivedBots: Bot[];
  archivedGroups: ComponentProps<typeof ShellSidebarHost>["archivedGroups"];
  rpc: ComponentProps<typeof ShellSidebarHost>["rpc"];
  refreshBots: ComponentProps<typeof ShellSidebarHost>["refreshBots"];
  footerLogos: ComponentProps<typeof ShellSidebarHost>["footerLogos"];
  user: ComponentProps<typeof ShellSidebarHost>["user"];
  openSettings: ReturnType<typeof import("./use-shell-settings").useShellSettings>["openSettings"];
  setOverlay: ComponentProps<typeof ShellOverlaysHost>["appOverlaysProps"]["setOverlay"];
  orderedVisibleBotIds: string[];
  multiviewOpen: boolean;
  toggleMultiview: () => void;
  fleetShell: ComponentProps<typeof ShellOverlaysHost>["fleetOverlaysProps"]["fleetShell"] & {
    ticker: ComponentProps<typeof ShellSidebarHost>["fleetTicker"];
  };
  helpersByBotId?: ComponentProps<typeof ShellSidebarHost>["helpersByBotId"];
  onOpenHelper?: ComponentProps<typeof ShellSidebarHost>["onOpenHelper"];
  multiviewSpaceId: string;
  botsRef: ComponentProps<typeof ShellWorkspaceBody>["multiviewProps"]["botsRef"];
  queries: ComponentProps<typeof ShellWorkspaceBody>["multiviewProps"]["queries"];
  chatPreferences: { streamReplies: boolean; composerModelPicker: boolean };
  showToolActivity: boolean;
  computerBot: Bot | undefined;
  openComputer: (botId?: string, takeControl?: boolean, wake?: boolean) => unknown;
  selectBot: (id: string) => void;
  openBot: (id: string) => void;
  setBots: ComponentProps<typeof ShellSidePanelHost>["setBots"];
  setGroups: ComponentProps<typeof ShellSidePanelHost>["setGroups"];
  read: {
    markBotRead: (botId: string) => void;
    markedUnreadMessageId: string | null | undefined;
    unreadAfterSeq: number | null;
  };
  inbox: { setFilter: (value: string | null) => void };
  groupId: string | undefined;
  jumpToReplyMessage: ComponentProps<
    typeof ShellWorkspaceBody
  >["chatColumnProps"]["onJumpToMessage"];
  panelCoversChat: boolean;
  findOpen: boolean;
  closeFind: () => void;
  findInputRef: ComponentProps<typeof ShellWorkspaceBody>["chatColumnProps"]["findInputRef"];
  focusComposer: () => void;
  voiceStatus: { ready?: boolean; transcribe?: boolean } | null | undefined;
  voiceCall: ComponentProps<typeof ShellWorkspaceBody>["composerProps"]["voiceCall"];
  voice: Omit<ComponentProps<typeof LazyIncomingCall>, "bots" | "onAnswered">;
  pages: {
    open: NonNullable<ComponentProps<typeof ShellSidebarHost>["pins"]>["onOpenPage"];
  };
  pointAsk: unknown;
  helper: {
    context: ComponentProps<typeof ShellWorkspaceBody>["helperContext"];
    panel: ComponentProps<typeof ShellSidePanelHost>["helperPanel"];
  };
  composerOptions: Parameters<
    ReturnType<typeof import("./side-chat/use-side-chats").useSideChats>["panel"]
  >[0]["composerOptions"];
  onCallBack: ComponentProps<typeof ShellWorkspaceBody>["transcriptProps"]["onCallBack"];
  sideChats: {
    start: ComponentProps<typeof ShellWorkspaceBody>["composerProps"]["startSideChat"];
    receipts: ComponentProps<typeof ShellWorkspaceBody>["transcriptProps"]["sideChats"];
    panel: ReturnType<typeof import("./side-chat/use-side-chats").useSideChats>["panel"];
  };
  paging: { loadingOlder: boolean; onLoadOlder: () => void };
  stopping: boolean;
  openApprovalSettings: ComponentProps<
    typeof ShellWorkspaceBody
  >["transcriptProps"]["onOpenApprovalSettings"];
  call: { botId?: string } | null | undefined;
  chatPanelOpen: boolean;
  toggleChatPanel: () => void;
  screenDockActive: boolean;
  screenDockOn: boolean;
  computerState: {
    computer: ComponentProps<typeof ShellSidePanelHost>["computer"];
    screenBotId?: string | null;
    screenFrameKey: string;
    heldScreen: NonNullable<
      ComponentProps<typeof ShellWorkspaceBody>["dockedScreenProps"]
    >["heldScreen"];
    setScreenFrame: (el: HTMLIFrameElement | null) => void;
    booting: boolean;
    computerViewport: NonNullable<
      ComponentProps<typeof ShellOverlaysHost>["computerOverlayProps"]
    >["computerViewport"];
  };
  computerControls: {
    embeddedScreenUrl: string | null;
    computerScreenError: NonNullable<
      ComponentProps<typeof ShellWorkspaceBody>["dockedScreenProps"]
    >["computerScreenError"];
    computerBooting: NonNullable<
      ComponentProps<typeof ShellWorkspaceBody>["dockedScreenProps"]
    >["computerBooting"];
    refreshDockedComputer: () => void;
    hasControl: boolean;
    takeDockedControl: NonNullable<
      ComponentProps<typeof ShellWorkspaceBody>["dockedScreenProps"]
    >["onTakeControl"];
    releaseComputer: NonNullable<
      ComponentProps<typeof ShellOverlaysHost>["computerOverlayProps"]
    >["onRelease"];
    panelProps: ComponentProps<typeof ShellSidePanelHost>["computerPanelProps"];
    onOpenComputer: ComponentProps<typeof ShellWorkspaceBody>["transcriptProps"]["onOpenComputer"];
    onReleaseComputer: ComponentProps<
      typeof ShellWorkspaceBody
    >["transcriptProps"]["onReleaseComputer"];
    holdComputerRecovery: () => void;
    screenProps: Omit<
      NonNullable<ComponentProps<typeof ShellOverlaysHost>["computerOverlayProps"]>,
      | "bot"
      | "computerViewport"
      | "recordingSkill"
      | "teachBusy"
      | "hasControl"
      | "composerRunning"
      | "stopping"
      | "sendError"
      | "onStopTeaching"
      | "onStopRun"
      | "onRelease"
      | "onTakeControl"
      | "onStart"
      | "onRefreshTeaching"
      | "onClose"
    >;
  };
  composerRunning: boolean;
  enterToSend: boolean;
  userBubble: ComponentProps<typeof ShellWorkspaceBody>["composerProps"]["sendColors"];
  modelShortcuts: {
    pickerProps: ComponentProps<typeof ShellWorkspaceBody>["composerProps"]["modelPicker"];
  };
  view: {
    resolveMemberName: ComponentProps<typeof ShellWorkspaceBody>["composerProps"]["memberName"];
    artifactTarget: ComponentProps<typeof ShellWorkspaceBody>["composerProps"]["artifactTarget"];
    resolveBot: ComponentProps<typeof ShellOverlaysHost>["settingsOverlaysProps"]["peerBot"];
    shownThreadId: string | undefined;
    transcriptProps: Partial<ComponentProps<typeof ShellWorkspaceBody>["transcriptProps"]>;
  };
  composerMentionTargets: ComponentProps<
    typeof ShellWorkspaceBody
  >["composerProps"]["mentionTargets"];
  agentSkills: ComponentProps<typeof ShellWorkspaceBody>["composerProps"]["agentSkills"];
  refreshAgentSkills: () => void;
  openChatSettings: (kind: "bot" | "group", id: string) => void;
  setModelFocusRequest: ComponentProps<
    typeof ShellSidePanelHost
  >["modelFocusRequest"] extends infer _
    ? (n: number) => void
    : never;
  showNewBotPrompt: boolean;
  thread: {
    messageScroll: ComponentProps<typeof ShellWorkspaceBody>["transcriptProps"]["scrollRef"];
    clearOpenThread: () => void;
    updateSnapshot: (update: (prev: ThreadSnapshot | null) => ThreadSnapshot | null) => void;
  };
  scrollRequest: ComponentProps<typeof ShellWorkspaceBody>["transcriptProps"]["scrollRequest"];
  clearScrollRequest: () => void;
  replyToMessage: ComponentProps<typeof ShellWorkspaceBody>["transcriptProps"]["onReply"];
  markMessageUnread: ComponentProps<typeof ShellWorkspaceBody>["transcriptProps"]["onMarkUnread"];
  quoteMessage: ComponentProps<typeof ShellWorkspaceBody>["transcriptProps"]["onQuote"];
  registerQuoteShortcut: ComponentProps<
    typeof ShellWorkspaceBody
  >["transcriptProps"]["onQuoteShortcutChange"];
  refreshActiveThread: ComponentProps<typeof ShellWorkspaceBody>["transcriptProps"]["onRefresh"];
  addSkillRoutine: ComponentProps<typeof ShellWorkspaceBody>["transcriptProps"]["onAddRoutine"];
  speakingMessageId: string | null;
  callHoldsSpeaker: boolean;
  speakMessage: ComponentProps<typeof ShellWorkspaceBody>["transcriptProps"]["onSpeak"];
  openImportSetup: ComponentProps<
    typeof ShellWorkspaceBody
  >["transcriptProps"]["onOpenImportSetup"];
  openAgentImport: () => void;
  panel: ComponentProps<typeof ShellSidePanelHost>["panel"];
  refreshGroupThread: ComponentProps<typeof ShellSidePanelHost>["refreshGroupThread"];
  setPanelCoversChat: (covered: boolean) => void;
  setPanelOverlays: (overlays: boolean) => void;
  routineList: ComponentProps<typeof ShellSidePanelHost>["routineList"];
  routineEditorProps: ComponentProps<typeof ShellSidePanelHost>["routineEditorProps"];
  modelFocusRequest: ComponentProps<typeof ShellSidePanelHost>["modelFocusRequest"];
  alive: { current: boolean };
  createBot: ComponentProps<typeof ShellOverlaysHost>["dialogsProps"]["createBot"];
  deleteRoutineDialogProps: ComponentProps<
    typeof ShellOverlaysHost
  >["dialogsProps"]["deleteRoutineDialogProps"];
  paletteActions: ComponentProps<typeof ShellOverlaysHost>["dialogsProps"]["paletteActions"];
  overlay: ComponentProps<typeof ShellOverlaysHost>["appOverlaysProps"]["overlay"];
  activeBotId: { current: string | undefined };
  messagingSurfaceEnabled: boolean;
  setFooterLogos: ComponentProps<
    typeof ShellOverlaysHost
  >["appOverlaysProps"]["onConnectedAppsChange"];
  openAndRefreshBot: (bot: Bot) => void;
  settingsSpace: ComponentProps<typeof ShellOverlaysHost>["settingsOverlaysProps"]["settingsSpace"];
  settingsSpaceId: string | null | undefined;
  renameSpace: ComponentProps<typeof ShellOverlaysHost>["settingsOverlaysProps"]["renameSpace"];
  removeSpace: ComponentProps<typeof ShellOverlaysHost>["settingsOverlaysProps"]["removeSpace"];
  leftSpace: ComponentProps<typeof ShellOverlaysHost>["settingsOverlaysProps"]["leftSpace"];
  refetchSession: ComponentProps<
    typeof ShellOverlaysHost
  >["settingsOverlaysProps"]["refetchSession"];
  peerConversation: ComponentProps<
    typeof ShellOverlaysHost
  >["settingsOverlaysProps"]["peerConversation"];
  setPeerConversation: (peer: { peerBotId: string; peerBotName: string } | null) => void;
  botNames: Map<string, string>;
  teamVpnChoice: ComponentProps<typeof ShellOverlaysHost>["teamVpnChoiceProps"]["choice"];
  setTeamVpnChoice: (
    choice: ComponentProps<typeof ShellOverlaysHost>["teamVpnChoiceProps"]["choice"],
  ) => void;
  bulkDialog: ComponentProps<typeof ShellOverlaysHost>["bulkDialogsProps"]["dialog"];
  setBulkDialog: (
    dialog: ComponentProps<typeof ShellOverlaysHost>["bulkDialogsProps"]["dialog"],
  ) => void;
  shortcutsOpen: boolean;
  setShortcutsOpen: (open: boolean) => void;
  recordingSkill: NonNullable<
    ComponentProps<typeof ShellOverlaysHost>["computerOverlayProps"]
  >["recordingSkill"];
  teachBusy: boolean;
  sendError: string | null;
  stopTeaching: () => void;
  stopRun: () => unknown;
  refreshActiveTeaching: NonNullable<
    ComponentProps<typeof ShellOverlaysHost>["computerOverlayProps"]
  >["onRefreshTeaching"];
}) {
  const composerProps: ComponentProps<typeof ShellWorkspaceBody>["composerProps"] = {
    startSideChat: sideChats.start,
    composer,
    inGroup,
    groupId,
    active,
    activeGroup,
    activeSnapshot,
    meId: userId,
    memberName: view.resolveMemberName,
    recordingSkill: Boolean(recordingSkill),
    running: composerRunning,
    enterToSend,
    sendColors: userBubble,
    modelPicker: chatPreferences.composerModelPicker ? modelShortcuts.pickerProps : null,
    onBotSaved: (updated) =>
      setBots((current) => current.map((bot) => (bot.id === updated.id ? updated : bot))),
    phoneCallsEnabled: bootstrapMe?.phoneCallsEnabled === true,
    voiceCall,
    dictationTranscribe: voiceStatus ? Boolean(voiceStatus.transcribe) : undefined,
    artifactTarget: view.artifactTarget,
    mentionTargets: composerMentionTargets,
    agentSkills,
    onSlashOpen: refreshAgentSkills,
    openSettings,
    openChatSettings,
    setPanel,
    setModelFocusRequest,
    vpn,
  };
  const deleteTarget = useMemo(
    () => (groupId ? { groupId } : active ? { botId: active.id } : undefined),
    [groupId, active?.id],
  );
  const canEditChat =
    inGroup || active?.conversationMode === "private" || (active?.canEdit ?? true);
  const messageDelete = useMessageDelete({
    rpc,
    target: deleteTarget,
    threadKey: activeSnapshot?.threadId,
    messages: activeSnapshot?.messages ?? [],
    canEditChat,
    meId: userId,
    updateSnapshot: thread.updateSnapshot,
    replyTargetId: composer.replyTarget?.id,
    clearReplyTarget: composer.clearReply,
  });
  const messageEdit = useMessageEdit({
    rpc,
    target: deleteTarget,
    threadKey: activeSnapshot?.threadId,
    canEditChat,
    meId: userId,
    updateSnapshot: thread.updateSnapshot,
  });
  const startMessageSelection = useCallback(
    (message: ThreadMessage) => {
      messageEdit.cancelEdit();
      messageDelete.startSelection(message);
    },
    [messageEdit.cancelEdit, messageDelete.startSelection],
  );
  const transcriptProps = {
    sideChats: sideChats.receipts,
    scrollRef: thread.messageScroll,
    scrollRequest,
    onScrollRequestHandled: clearScrollRequest,
    ...(view.transcriptProps as Partial<
      ComponentProps<typeof ShellWorkspaceBody>["transcriptProps"]
    >),
    ...composer.transcriptProps,
    markedUnreadMessageId: read.markedUnreadMessageId,
    showToolActivity,
    unreadAfterSeq: read.unreadAfterSeq,
    ...paging,
    userBubble,
    onCallBack,
    onOpenBot: openBot,
    onAnswer: composer.answerMessage,
    onReply: replyToMessage,
    onMarkUnread: markMessageUnread,
    onQuote: quoteMessage,
    onQuoteShortcutChange: registerQuoteShortcut,
    onReact: composer.reactToMessage,
    onJumpToMessage: jumpToReplyMessage,
    onOpenPeerMessages: setPeerConversation,
    onRefresh: refreshActiveThread,
    onBotChanged: refreshBots,
    onAddRoutine: addSkillRoutine,
    voiceReady: Boolean(voiceStatus?.ready),
    speakingMessageId,
    callHoldsSpeaker,
    onSpeak: speakMessage,
    onOpenComputer: computerControls.onOpenComputer,
    onReleaseComputer: computerControls.onReleaseComputer,
    onOpenImportSetup: openImportSetup,
    onOpenAgentImport: openAgentImport,
    onOpenApprovalSettings: openApprovalSettings,
    canEditChat,
    onEditMessage: messageEdit.startEdit,
    editingMessageId: messageEdit.editingMessageId,
    editingMessageBusy: messageEdit.saving,
    onCancelEditMessage: messageEdit.cancelEdit,
    onSaveEditMessage: messageEdit.saveEdit,
    onDeleteMessage: messageDelete.requestDeleteSingle,
    onDeleteTurn: messageDelete.requestDeleteTurn,
    selectedMessageIds: messageDelete.selectedIds,
    onStartMessageSelection: startMessageSelection,
    onToggleMessageSelection: messageDelete.toggleSelection,
    rpc,
  } as ComponentProps<typeof ShellWorkspaceBody>["transcriptProps"];

  return (
    <BotsSidebarLayout
      userId={userId}
      collapsed={sidebar.collapsed}
      onCollapsedChange={sidebar.setCollapsedPref}
      onPreviewCollapsedChange={sidebar.setCollapsed}
      computerOpen={computerOpen}
      data-testid="shell-root"
      data-ready={shellReady}
      className="relative flex h-full min-h-0 min-w-0 overflow-hidden bg-background text-foreground/90 [&[data-resizing-sidebar]_*[data-slot=sidebar-gap]]:transition-none [&[data-resizing-sidebar]_*[data-slot=sidebar-container]]:transition-none"
      {...swipeHandlers}
    >
      <ComputerUpdateProgress
        onCompleted={() => {
          if (active) void refreshThread(active.id);
        }}
      />
      {bootstrapMe !== undefined ? (
        <HostComputerPrompt initialMe={bootstrapMe ?? undefined} onMeUpdated={setBootstrapMe} />
      ) : null}
      {userId && bootstrapMe ? (
        <TimezonePrompt
          key={userId}
          userId={userId}
          timezone={bootstrapMe.timezone}
          onSaved={(me, adopted) => setBootstrapMe((prev) => withSavedTimezone(prev, me, adopted))}
        />
      ) : null}
      <ShellSidebarHost
        scrollRef={attachSidebarScrollRef}
        isMobile={isMobileSidebar}
        mobileOpen={mobileSidebarOpen}
        setMobileOpen={setMobileSidebarOpen}
        density={botsSidebarDensity}
        sidebar={sidebar}
        createMenuOpen={createMenuOpen}
        setCreateMenuOpen={setCreateMenuOpen}
        search={search}
        bots={bots}
        groups={groups}
        collapsedSidebarSections={collapsedSidebarSections}
        toggleSidebarSection={toggleSidebarSection}
        setPanel={setPanel}
        navigate={navigate}
        dialogs={dialogs}
        chatMenu={chatMenu}
        bootstrapMe={bootstrapMe}
        botSections={botSections}
        spaces={spaces}
        rosterDrop={rosterDrop}
        openSpaceChat={openSpaceChat}
        openSpaceSettings={openSpaceSettings}
        pins={{ rpc, queries, enabled: Boolean(bootstrapMe?.spaceId), onOpenPage: pages.open }}
        changelog={{ me: bootstrapMe, rpc, onMeUpdated: setBootstrapMe }}
        inGroup={inGroup}
        active={active}
        activeGroup={activeGroup}
        selectedBotIds={multiview.highlightedBotIds}
        dismissedRunErrorIds={composer.dismissedRunErrorIds}
        displayedRunError={composer.displayedRunError}
        reorderRosterBot={roster.reorderRosterBot}
        activeSnapshot={activeSnapshot}
        bulk={bulk}
        vpn={vpn}
        snoozeNow={snoozeNow}
        snooze={snooze}
        archivedBots={archivedBots}
        archivedGroups={archivedGroups}
        rpc={rpc}
        refreshBots={refreshBots}
        footerLogos={footerLogos}
        user={user}
        setFilter={inbox.setFilter}
        billingEnabled={Boolean(bootstrapMe?.billingEnabled)}
        openTemplates={() => setOverlay({ kind: "templates" })}
        openSettings={openSettings}
        setOverlay={setOverlay}
        hasSelectableBots={orderedVisibleBotIds.length > 0}
        multiviewOpen={multiviewOpen}
        onToggleMultiview={toggleMultiview}
        fleetTicker={fleetShell.ticker}
        helpersByBotId={helpersByBotId}
        onOpenHelper={onOpenHelper}
      />

      <ShellWorkspaceBody
        multiviewOpen={multiviewOpen}
        multiviewProps={{
          spaceId: multiviewSpaceId,
          isMobile: isMobileSidebar,
          drawerOpen: mobileSidebarOpen,
          covered: computerOpen,
          bots,
          botsRef,
          archivedBots,
          activeBotId: inGroup ? undefined : active?.id,
          rpc,
          queries,
          meId: userId,
          streamReplies: chatPreferences.streamReplies,
          showToolActivity,
          sandboxProvider: bootstrapMe?.sandboxProvider,
          maximizedBotId: computerOpen ? (computerBot?.id ?? null) : null,
          onOpenNavigation: () => setMobileSidebarOpen(true),
          onMaximize: (id) => void openComputer(id),
          onOpenFullChat: selectBot,
          onOpenBot: openBot,
          onCreateBot: () => dialogs.setCreateBotOpen(true),
          onExit: () => multiviewOpenPreference.set(false),
          refreshBots,
          onBotUpdated: (updated) =>
            setBots((current) => current.map((bot) => (bot.id === updated.id ? updated : bot))),
          onUpgrade: () => openSettings("billing"),
          onSeen: read.markBotRead,
          tiles: multiview,
          modelPicker: chatPreferences.composerModelPicker
            ? { onConnect: () => openSettings("models") }
            : null,
        }}
        chatColumnProps={{
          pinTarget: groupId ? { groupId } : active ? { botId: active.id } : undefined,
          cartThreadId: view.shownThreadId,
          onJumpToMessage: jumpToReplyMessage,
          drawerOpen: mobileSidebarOpen,
          covered: panelCoversChat,
          findOpen,
          findInputRef,
          pointAsk: composer.pointAsk,
          onCloseFind: () => {
            closeFind();
            focusComposer();
          },
        }}
        chatHeaderProps={{
          inGroup,
          active,
          activeGroup,
          activeSnapshot,
          panelOpen: chatPanelOpen,
          onOpenNavigation: () => setMobileSidebarOpen(true),
          onTogglePanel: toggleChatPanel,
          vpn,
          screenDocked: screenDockActive,
          onToggleScreenDock: () => screenDockPreference.set(!screenDockOn),
          multiviewOpen,
          onToggleMultiview: toggleMultiview,
        }}
        dockedScreenProps={
          screenDockActive && active && !computerOpen
            ? {
                bot: active,
                computer: computerState.computer,
                embeddedScreenUrl: computerControls.embeddedScreenUrl,
                screenBotId: computerState.screenBotId ?? null,
                screenFrameKey: computerState.screenFrameKey,
                heldScreen: computerState.heldScreen,
                screenFrameRef:
                  chatPanelOpen && isMobileSidebar ? undefined : computerState.setScreenFrame,
                computerScreenError: computerControls.computerScreenError,
                computerBooting: computerControls.computerBooting,
                booting: computerState.booting,
                working: composerRunning,
                onWake: () => void openComputer(undefined, false, true),
                onRefresh: computerControls.refreshDockedComputer,
                hasControl: computerControls.hasControl,
                onTakeControl: computerControls.takeDockedControl,
                onRelease: () => computerControls.releaseComputer(),
                onOpenFullWindow: () => void openComputer(active.id),
                onClose: () => screenDockPreference.set(false),
              }
            : null
        }
        composerProps={composerProps}
        selectionBar={
          messageDelete.selectedIds ? (
            <MessageSelectionBar
              count={messageDelete.selectedCount}
              busy={messageDelete.deleting}
              onCancel={messageDelete.cancelSelection}
              onDelete={messageDelete.requestDeleteSelected}
            />
          ) : undefined
        }
        showNewBotPrompt={showNewBotPrompt}
        onNewBot={() => dialogs.setCreateBotOpen(true)}
        screenDockActive={screenDockActive}
        helperContext={helper.context}
        transcriptKey={activeSnapshot?.threadId}
        transcriptProps={transcriptProps}
      />

      <PageViewHost />
      {messageDelete.dialogCopy ? (
        <ConfirmDialog
          title={messageDelete.dialogCopy.title}
          description={messageDelete.dialogCopy.description}
          confirmLabel={messageDelete.dialogCopy.confirmLabel}
          variant="destructive"
          busy={messageDelete.deleting}
          onCancel={messageDelete.cancelDelete}
          onConfirm={() => void messageDelete.confirmDelete()}
        />
      ) : null}
      <CallCard onSettings={() => openSettings("voice")} />
      <LazyIncomingCall
        {...voice}
        bots={!pointAsk && bootstrapMe?.phoneCallsEnabled ? bots : []}
        onAnswered={(botId) => navigate(`/app/${botId}`)}
      />

      <ShellSidePanelHost
        rpc={rpc}
        sideChat={sideChats.panel({ composerOptions, composerProps, transcriptProps })}
        helperPanel={helper.panel}
        panel={multiviewOpen ? null : panel}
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
        discardChatAttachments={composer.discardThreadAttachments}
        onCoversChat={setPanelCoversChat}
        onOverlays={setPanelOverlays}
        computerOpen={computerOpen}
        vpn={vpn}
        computer={computerState.computer}
        computerPanelProps={computerControls.panelProps}
        screenDockActive={screenDockActive}
        isMobileSidebar={isMobileSidebar}
        bootstrapMe={bootstrapMe}
        setBootstrapMe={setBootstrapMe}
        holdComputerRecovery={computerControls.holdComputerRecovery}
        openComputerSettings={() => openSettings("computer")}
        routineList={routineList}
        routineEditorProps={routineEditorProps}
        openBot={openBot}
        onConnectModelProvider={(provider) => openSettings("models", null, provider)}
        modelFocusRequest={modelFocusRequest}
        onClearBot={(bot) => dialogs.setClearTarget({ kind: "bot", chat: bot })}
      />

      <ShellOverlaysHost
        dialogsProps={{
          dialogs,
          rpc,
          bots,
          activeId: active?.id,
          activeGroupId: activeGroup?.id,
          alive,
          navigate,
          setPanel,
          refreshBots,
          closeMobileSidebar: () => setMobileSidebarOpen(false),
          createBot,
          vpn: vpn.overview?.supported ? vpn : undefined,
          me: bootstrapMe,
          spaces,
          discardChatAttachments: composer.discardThreadAttachments,
          clearOpenThread: thread.clearOpenThread,
          deleteRoutineDialogProps,
          paletteActions,
        }}
        appOverlaysProps={{
          overlay,
          setOverlay,
          activeBotId: activeBotId.current,
          activeBot: active,
          activeGroupId: inGroup ? groupId : undefined,
          activeThreadId: shownBotThreadId(active?.id, activeSnapshot, active?.threadId),
          stdioEnabled: bootstrapMe?.mcpStdioEnabled === true,
          messagingEnabled: messagingSurfaceEnabled,
          onConnectedAppsChange: setFooterLogos,
          onOpenBot: openAndRefreshBot,
        }}
        settingsOverlaysProps={{
          rpc,
          queries,
          overlay,
          setOverlay,
          settingsSpace,
          showSettings: settingsSpaceId === null || Boolean(settingsSpace),
          spaces,
          renameSpace,
          removeSpace,
          leftSpace,
          refreshSpaces: () => refreshBots(),
          alive,
          user,
          refetchSession,
          bootstrapMe,
          setBootstrapMe,
          messagingEnabled: messagingSurfaceEnabled,
          peerConversation,
          setPeerConversation,
          active,
          peerBot: view.resolveBot,
          openNewSpace: (spaceId) => dialogs.setNewSpaceOpen({ spaceId }),
          onOpenBot: openAndRefreshBot,
          vpn,
          botNames,
        }}
        fleetOverlaysProps={{ fleetShell, bots, rpc }}
        vpnPromptsProps={{ vpn, botNames, activeBotId: active?.id }}
        teamVpnChoiceProps={{ vpn, choice: teamVpnChoice, onClose: () => setTeamVpnChoice(null) }}
        bulkDialogsProps={{
          dialog: bulkDialog,
          activeSpaceId: bootstrapMe?.spaceId,
          voiceTranscribe: Boolean(voiceStatus?.transcribe),
          rpc,
          onClose: () => setBulkDialog(null),
          onCompleted: async (options) => {
            await refreshBots(options?.includeArchived);
            if (options?.clearSelection !== false) bulk.clearSelection();
          },
        }}
        shortcutsProps={{
          open: shortcutsOpen,
          onOpenChange: setShortcutsOpen,
          host: { desktop: Boolean(desktopBridge()), apple: isApplePlatform() },
          dictation: Boolean(bootstrapMe?.phoneCallsEnabled),
          modelPicker: chatPreferences.composerModelPicker,
        }}
        computerOverlayProps={
          computerOpen && computerBot
            ? {
                ...computerControls.screenProps,
                bot: computerBot,
                computerViewport: computerState.computerViewport,
                recordingSkill,
                teachBusy,
                hasControl: computerControls.hasControl,
                composerRunning,
                stopping,
                sendError,
                onStopTeaching: stopTeaching,
                onStopRun: () => void stopRun(),
                onRelease: computerControls.releaseComputer,
                onTakeControl: () => void openComputer(computerBot.id, true),
                onStart: () => void openComputer(computerBot.id),
                onRefreshTeaching: refreshActiveTeaching,
                onClose: () => setComputerOpen(false),
              }
            : null
        }
      />
    </BotsSidebarLayout>
  );
}
