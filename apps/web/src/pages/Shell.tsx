import type { Bot, FleetHelperSummary } from "@rakazo/contracts";
import { alertSoundsFromPreferences } from "@rakazo/contracts";
import { bestEffort } from "@rakazo/logging/best-effort";
import { useIsMobile } from "@rakazo/ui-web/hooks/use-mobile";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { PageLoading } from "../components/PageLoading";
import { authClient } from "../lib/auth/auth";
import { buildHelpersByBotId } from "../lib/chat/helper-tree";
import { toolActivityPreference } from "../lib/chat/tool-activity-preference";
import {
  computeSpaceUrgencyEntries,
  documentTitleWithUrgency,
  nextAttentionChatRoute,
  rollupUrgency,
  urgencyCycleOrder,
} from "../lib/chat/urgency";
import { composerEnterToSendPreference } from "../lib/composer/composer-enter-to-send-pref";
import { PagesProvider, usePagesForChat } from "../lib/pages/pages";
import { useDesktopMacApps } from "../lib/platform/desktop-mac-apps";
import { usePreloadRecoveryState } from "../lib/platform/preload-recovery";
import { botsSidebarDensityPreference } from "../lib/preferences/bots-sidebar-density-pref";
import { chatPreferencesQuery, useChatPreferences } from "../lib/preferences/chat-preferences";
import { multiviewOpenPreference } from "../lib/preferences/multiview-pref";
import { queryClient, spaceQueries } from "../lib/query/query";
import type { RpcClient } from "../lib/query/rpc";
import { createSpaceRpc, rpcForSpace, selectedSpaceId } from "../lib/query/rpc";
import { SpaceRpcProvider } from "../lib/query/space-rpc";
import { InboundOriginProvider } from "../lib/routines/inbound-url";
import { screenDockPreference } from "../lib/screen-dock";
import { publishAlertSounds } from "../lib/sounds/alert-sound-preference";
import { useRailSpaceSwitch } from "./shell/app-rail";
import type { CreateBotDialogInput } from "./shell/bots/create-bot-dialog";
import { createBotInSpace } from "./shell/bots/create-bot-in-space";
import { useTeaching } from "./shell/bots/use-teaching";
import { useChatMenu } from "./shell/chat/chat-context-menu";
import { useHelperDetails } from "./shell/chat/helper-details";
import { useChatRead } from "./shell/chat/use-chat-read";
import { useMessageActions } from "./shell/chat/use-message-actions";
import { useMessageJump } from "./shell/chat/use-message-jump";
import { useReadAloud } from "./shell/chat/use-read-aloud";
import { useThreadState } from "./shell/chat/use-thread-state";
import { useThreadSync } from "./shell/chat/use-thread-sync";
import { useTranscriptView } from "./shell/chat/use-transcript-view";
import { useComposerActions } from "./shell/composer/use-composer-actions";
import { useComposerMentions } from "./shell/composer/use-composer-mentions";
import { useComposerModelShortcuts } from "./shell/composer/use-composer-model-shortcuts";
import type { PendingVpnChoice } from "./shell/computer-vpn-control";
import { useComputerControls, useComputerState } from "./shell/computers/use-computer";
import { useFleetShell } from "./shell/fleet/FleetShellHost";
import { useMultiviewTiles } from "./shell/multiview/use-multiview-tiles";
import { usePointAsk } from "./shell/point-ask/use-point-ask";
import { ShellBody } from "./shell/ShellBody";
import { useShellDialogs } from "./shell/shell-dialogs";
import { cycleBotId } from "./shell/shell-shortcuts";
import { useSideChats } from "./shell/side-chat/use-side-chats";
import type { BulkBotTarget } from "./shell/sidebar/bulk-bot-actions";
import type { BulkDialogState } from "./shell/sidebar/bulk-bot-dialogs";
import { useBulkBotSelection } from "./shell/sidebar/use-bulk-bot-selection";
import { useChatSnooze } from "./shell/sidebar/use-chat-snooze";
import { useMobileSidebar } from "./shell/sidebar/use-mobile-sidebar";
import { useSidebarExpansion } from "./shell/sidebar/use-sidebar-expansion";
import { useInboxNavigation } from "./shell/sidebar/use-sidebar-scroll";
import { useSidebarSearch } from "./shell/sidebar/use-sidebar-search";
import { useSidebarView } from "./shell/sidebar/use-sidebar-view";
import { useSnoozeClock } from "./shell/sidebar/use-snooze-clock";
import {
  useRosterDrop,
  useSpaceBootstrap,
  useSpaceRoster,
  useSpaceRosterSeed,
} from "./shell/sidebar/use-space-roster";
import { useSpaceEpoch } from "./shell/space-switch";
import { useActiveChat } from "./shell/use-active-chat";
import { useBotCall } from "./shell/use-bot-call";
import { useBrowserNotifications } from "./shell/use-browser-notifications";
import { isBotVpnBroken, useComputerVpn } from "./shell/use-computer-vpn";
import { usePaletteActions } from "./shell/use-palette-actions";
import { useReportedUiLocale } from "./shell/use-reported-ui-locale";
import { chatSettingsOpener, useRightPanel, useRightPanelRestore } from "./shell/use-right-panel";
import { useRoutineEditor } from "./shell/use-routine-editor";
import { useRoutineList } from "./shell/use-routine-list";
import { chatAlertRoute, useShellNavigation } from "./shell/use-shell-navigation";
import { useShellReadyMarks } from "./shell/use-shell-ready-marks";
import { useShellSettings } from "./shell/use-shell-settings";
import { useShellShortcutActions } from "./shell/use-shell-shortcut-actions";
import { useShellStatus } from "./shell/use-shell-status";
import { useSpaceActions } from "./shell/use-space-actions";
import { useOpenSpaceChat } from "./shell/use-space-switch";

export function ShellPage() {
  const spaceEpoch = useSpaceEpoch();
  const inbox = useInboxNavigation();
  return <SpaceShell key={spaceEpoch} inbox={inbox} />;
}

function SpaceShell({ inbox }: { inbox: ReturnType<typeof useInboxNavigation> }) {
  const { botId, groupId } = useParams();
  const [shellSpaceId] = useState(selectedSpaceId);
  const [landingRpc] = useState(() => createSpaceRpc(shellSpaceId));
  const session = authClient.useSession();
  const userId = session.data?.user.id;
  // Held from the first render, so Cmd/Ctrl+N works before the sidebar has data.
  const [createMenuOpen, setCreateMenuOpen] = useState(false);
  const { seed, startChat } = useSpaceRosterSeed(userId ?? null, shellSpaceId, botId, groupId);
  const {
    navigate,
    navigationRevision,
    overlayRevision,
    alive,
    searchParams,
    setSearchParams,
    searchParamsRef,
    redirectKeepingOverlay,
    overlay,
    setOverlay,
  } = useShellNavigation();
  const roster = useSpaceRoster({ rpc: landingRpc, seed, navigate, redirectKeepingOverlay });
  const {
    groups,
    setGroups,
    groupsRef,
    bots,
    setBots,
    botsRef,
    botSections,
    spaces,
    setSpaces,
    firstBotDue,
    archivedBots,
    archivedGroups,
    initialBotsLoaded,
    initialLoadFailed,
    bootstrapMe,
    setBootstrapMe,
    refreshBots,
  } = roster;
  // Resuming a paused default must not redirect actions away from the visible chat.
  const openSpaceId = shellSpaceId ?? bootstrapMe?.spaceId ?? null;
  const rpc = openSpaceId ? rpcForSpace(openSpaceId) : landingRpc;
  const queries = spaceQueries(userId ?? null, openSpaceId);
  const otherChats = spaces.flatMap((space) => [...space.bots, ...space.groups]);
  const snoozeNow = useSnoozeClock([...bots, ...groups, ...otherChats]);
  const snooze = useChatSnooze({
    rpc,
    openSpaceId: bootstrapMe?.spaceId,
    setBots,
    setGroups,
    setSpaces,
    refreshBots,
  });
  const { collapsedSidebarSections, toggleSidebarSection } = useSidebarExpansion(userId);
  const search = useSidebarSearch({ rpc, navigate });
  const { data: me } = useQuery({
    ...chatPreferencesQuery(queries, userId),
    placeholderData: bootstrapMe && bootstrapMe.userId === userId ? bootstrapMe : undefined,
  });
  const chatPreferences = useChatPreferences(me?.chatPreferences);
  publishAlertSounds(alertSoundsFromPreferences(me?.chatPreferences));
  const enterToSend = composerEnterToSendPreference.use();
  const showToolActivity = toolActivityPreference.use();
  const thread = useThreadState(chatPreferences.streamReplies);
  const { snapshot } = thread;
  const botsSidebarDensity = botsSidebarDensityPreference.use();
  const rightPanel = useRightPanel({ searchParams, setSearchParams });
  const { panel, setPanel, modelFocusRequest, setModelFocusRequest } = rightPanel;
  const [peerConversation, setPeerConversation] = usePreloadRecoveryState<{
    peerBotId: string;
    peerBotName: string;
  } | null>("peerConversation", null);
  const {
    agentSkills,
    refreshAgentSkills,
    messagingEnabled: messagingSurfaceEnabled,
    messagingProviders,
    messagingIdentities,
    chatConnections,
    voiceStatus,
  } = useShellStatus(queries, Boolean(session.data?.user));
  const { mobileSidebarOpen, setMobileSidebarOpen, swipeHandlers } = useMobileSidebar();
  const isMobileSidebar = useIsMobile();
  const [panelCoversChat, setPanelCoversChat] = useState(false);
  const [panelOverlays, setPanelOverlays] = useState(false);
  const pages = usePagesForChat();
  const openSpaceChatRef = useRef<(spaceId: string, path: string) => void>(() => {});
  const sidebar = useSidebarView({
    filter: inbox.filter,
    setFilter: inbox.setFilter,
    userId,
    isMobile: isMobileSidebar,
    bootstrapMe,
    spaces,
    bots,
    groups,
    botSections,
    searchQuery: search.query,
    now: snoozeNow,
    openSpaceChat: openSpaceChatRef,
  });
  const allSidebarBots = useMemo(() => {
    const byId = new Map<string, BulkBotTarget>();
    for (const bot of bots) byId.set(bot.id, bot);
    for (const space of spaces) {
      for (const bot of space.bots) {
        if (!byId.has(bot.id)) byId.set(bot.id, bot);
      }
    }
    return [...byId.values()];
  }, [bots, spaces]);
  const orderedVisibleBotIds = useMemo(
    () =>
      sidebar.sidebarGroups.flatMap((group) =>
        group.bots.flatMap((item) => (item.kind === "bot" ? [item.chat.id] : [])),
      ),
    [sidebar.sidebarGroups],
  );
  const allBotIds = useMemo(() => new Set(allSidebarBots.map((bot) => bot.id)), [allSidebarBots]);
  const sidebarScrollElRef = useRef<HTMLDivElement | null>(null);
  const attachSidebarScrollRef = useCallback(
    (node: HTMLDivElement | null) => {
      sidebarScrollElRef.current = node;
      inbox.scrollRef(node);
    },
    [inbox.scrollRef],
  );
  const bulk = useBulkBotSelection({
    orderedBotIds: orderedVisibleBotIds,
    allBotIds,
    active:
      !sidebar.mini &&
      (!isMobileSidebar || mobileSidebarOpen) &&
      !search.showSpaceSearch &&
      !search.activityMode,
    scrollContainerRef: sidebarScrollElRef,
  });
  const [bulkDialog, setBulkDialog] = useState<BulkDialogState>(null);
  const bulkSelectedBots = useMemo(
    () => allSidebarBots.filter((bot) => bulk.selectedIds.has(bot.id)),
    [allSidebarBots, bulk.selectedIds],
  );
  const { inGroup, routeChat, active, activeGroup, activeBotId, activeGroupId, userBubble } =
    useActiveChat({ botId, groupId, startChat, bots, groups, now: snoozeNow });
  const { call, onCallBack, voiceCall, voice } = useBotCall({
    bot: inGroup ? undefined : active,
    phoneCallsEnabled: Boolean(bootstrapMe?.phoneCallsEnabled),
    voiceStatus,
    openVoiceSettings: () => openSettings("voice"),
    spaceId: openSpaceId,
  });
  const selectBot = useCallback(
    (id: string) => {
      multiviewOpenPreference.set(false);
      setMobileSidebarOpen(false);
      navigate(`/app/${id}`);
    },
    [navigate, setMobileSidebarOpen],
  );
  const multiviewOpen = multiviewOpenPreference.use();
  const toggleMultiview = useCallback(
    () => multiviewOpenPreference.set(!multiviewOpenPreference.get()),
    [],
  );
  const multiviewSpaceId = bootstrapMe?.spaceId ?? shellSpaceId ?? "default";
  const multiview = useMultiviewTiles({
    spaceId: multiviewSpaceId,
    bots,
    activeBotId: inGroup ? undefined : active?.id,
    open: multiviewOpen,
  });
  const screenDockOn = screenDockPreference.use();
  const screenDockActive = screenDockOn && !inGroup && Boolean(active);
  const computerState = useComputerState({
    rpc,
    panel: multiviewOpen ? null : panel,
    activeId: active?.id,
    activeBotId,
    docked: screenDockActive && !multiviewOpen,
  });
  const { computerOpen, setComputerOpen, commitComputer } = computerState;
  useReportedUiLocale(rpc, bootstrapMe?.locale);
  const dialogs = useShellDialogs();
  const rosterSignals = useSpaceBootstrap({
    roster,
    thread,
    commitComputer,
    userId,
    shellSpaceId,
    seed,
    startChat,
    botId,
    groupId,
    chat: groupId ? { groupId } : active ? { botId: active.id } : undefined,
    navigate,
    redirectKeepingOverlay,
    openSpaceChat: openSpaceChatRef,
  });
  const { notifyBrowserForEvent, flushPendingBrowserNotifications } = useBrowserNotifications(
    bots,
    botsRef,
    {
      rpc: landingRpc,
      activeBotId,
      activeGroupId,
      notificationSounds: me?.chatPreferences?.notificationSounds,
      soundsMuted: me?.chatPreferences?.soundsMuted,
      soundCues: me?.chatPreferences?.soundCues,
      openChat: (chat) => {
        setMobileSidebarOpen(false);
        if (chat.spaceId && chat.spaceId !== shellSpaceId)
          openSpaceChatRef.current(chat.spaceId, chatAlertRoute(chat));
        else navigate(chatAlertRoute(chat));
      },
      meId: userId,
      groupsRef,
      roster: rosterSignals,
    },
  );
  useDesktopMacApps(rpc, shellSpaceId, inGroup ? undefined : active?.id);
  const live = voiceStatus?.realtime && voiceStatus.ready;
  const pointAsk = usePointAsk({ bots, activeBotId: active?.id, navigate, me: bootstrapMe, live });
  const read = useChatRead({
    snapshot: searchParams.get("m") ? null : snapshot,
    rpc,
    active,
    groupId,
    activeGroup,
    setBots,
    setGroups,
    snoozeNow,
    hidden: pointAsk !== null && pointAsk.state.phase !== "panel",
  });
  const {
    refreshThread,
    refreshGroupThread,
    refreshThreadRef,
    refreshGroupThreadRef,
    refreshActiveThread,
    paging,
    terminalRunReceipts,
  } = useThreadSync({
    rpc,
    queries,
    thread,
    computerState,
    seed,
    active,
    inGroup,
    groupId,
    activeGroup,
    activeBotId,
    activeGroupId,
    botsRef,
    searchParamsRef,
    refreshBots,
    notifyBrowserForEvent,
  });
  const {
    editorProps: routineEditorProps,
    deleteDialogProps: deleteRoutineDialogProps,
    editingRoutine,
    restoreRoutine,
    editRoutine,
    startRoutine,
    runFromList,
    resetRoutineTarget,
    leaveRoutine,
    addSkillRoutine,
  } = useRoutineEditor({
    rpc,
    active,
    activeBotId,
    timezone: bootstrapMe?.timezone,
    inboundOrigin: bootstrapMe?.inboundOrigin,
    setBots,
    refreshThread,
    openGroup: (id) => navigate(`/app/g/${id}`),
    setPanel,
    messagingIdentities,
    chatConnections,
    messagingProviders,
  });
  // Until this visit's read lands, a bot shows the skills it had last time.
  const activeTaughtSkills = !active
    ? []
    : thread.taughtSkillsBotId === active.id
      ? thread.taughtSkills
      : (queryClient.getQueryData(queries.skills.list.queryKey({ input: { botId: active.id } })) ??
        []);
  const recordingSkill = activeTaughtSkills.find((skill) => skill.status === "recording") ?? null;
  const modelShortcuts = useComposerModelShortcuts({
    botId: inGroup ? undefined : active?.id,
    enabled: chatPreferences.composerModelPicker && !recordingSkill,
  });
  const jumpToNextAttentionChatRef = useRef<() => boolean>(() => false);
  const cycleUrgentBotRef = useRef<(step: 1 | -1) => boolean>(() => false);
  const {
    chatPanelOpen,
    toggleChatPanel,
    focusComposer,
    registerQuoteShortcut,
    shortcutsOpen,
    setShortcutsOpen,
    findOpen,
    closeFind,
    findInputRef,
  } = useShellShortcutActions({
    botId,
    groupId,
    active,
    activeGroup,
    bots,
    botSections,
    snoozeNow,
    navigate,
    selectBot,
    setCommandPaletteOpen: dialogs.setCommandPaletteOpen,
    setCreateMenuOpen,
    setOverlay,
    panel,
    setPanel,
    panelOverlays,
    computerOpen,
    isMobileSidebar,
    mobileSidebarOpen,
    setMobileSidebarOpen,
    sidebarCollapsed: sidebar.collapsed,
    setSidebarCollapsed: sidebar.setCollapsedPref,
    openSidebarSearch: () => search.setSearchOpen(true),
    modelShortcuts,
    refreshThread,
    jumpToNextAttentionChat: () => jumpToNextAttentionChatRef.current(),
    cycleUrgentBot: (step) => cycleUrgentBotRef.current(step),
  });
  const {
    settingsSpaceId,
    settingsSpace,
    openSettings,
    openSpaceSettings,
    openApprovalSettings,
    openImportSetup,
    openAgentImport,
  } = useShellSettings({
    approvalOverrides: () => queryClient.fetchQuery(queries.spaceSettings.overrides.queryOptions()),
    overlay,
    setOverlay,
    searchParams,
    setSearchParams,
    spaces,
    currentSpaceId: selectedSpaceId() ?? bootstrapMe?.spaceId ?? null,
    initialBotsLoaded,
    refreshActiveThread,
  });
  const openSpaceChat = useOpenSpaceChat({
    bootstrapSpaceId: bootstrapMe?.spaceId,
    userId,
    navigate,
    navigationRevision,
    overlayRevision,
    closeMobileSidebar: () => setMobileSidebarOpen(false),
    beginSpaceSwitch: roster.beginSpaceSwitch,
  });
  useLayoutEffect(() => {
    openSpaceChatRef.current = openSpaceChat;
  }, [openSpaceChat]);
  useRailSpaceSwitch(openSpaceChat);

  const view = useTranscriptView({
    snapshot,
    inGroup,
    groupId,
    active,
    activeGroup,
    bots,
    archivedBots,
    meId: userId,
  });
  const { activeSnapshot, transcript, composerRunning } = view;
  const sideChats = useSideChats(rpc, userId, view, setPanel);
  const { composerMentionTargets, footerLogos, setFooterLogos } = useComposerMentions({
    rpc,
    queries,
    bots,
    groups,
    inGroup,
    groupId,
    integrationsOpen: overlay?.kind === "integrations",
    initialBotsLoaded,
  });
  // Hide the prompt while navigating to onboarding or reopening a group chat.
  const showNewBotPrompt =
    initialBotsLoaded &&
    bots.length === 0 &&
    !activeGroup &&
    !routeChat?.groupId &&
    (groups.length > 0 ||
      archivedBots.length > 0 ||
      archivedGroups.length > 0 ||
      spaces.some((space) => space.hasContent) ||
      // Someone who has chatted before, in a new organization: nothing is on its way to them.
      !firstBotDue);
  const shellReady =
    initialBotsLoaded &&
    (inGroup
      ? Boolean(activeGroup && activeSnapshot)
      : bots.length === 0 || Boolean(active && activeSnapshot));

  useShellReadyMarks({
    botsLoaded: initialBotsLoaded,
    active,
    snapshotBotId: snapshot?.botId,
    ready: shellReady,
  });

  const { scrollRequest, clearScrollRequest, jumpToReplyMessage } = useMessageJump({
    rpc,
    queries,
    thread,
    commitComputer,
    transcript,
    active,
    inGroup,
    groupId,
    activeBotId,
    activeGroupId,
    searchParams,
    setSearchParams,
    setPanel,
    setPanelState: rightPanel.setPanelState,
    editRoutine,
    resetRoutineTarget,
  });
  const helper = useHelperDetails(activeSnapshot?.messages, panel, setPanel, jumpToReplyMessage, {
    botId: inGroup ? undefined : active?.id,
    groupId: inGroup ? groupId : undefined,
    rpc,
    searchParams,
    setSearchParams,
  });
  const computerControls = useComputerControls({
    rpc,
    state: computerState,
    panel: multiviewOpen ? null : panel,
    active,
    bots,
    botsRef,
    activeBotId,
    activeGroupId,
    runStatus: snapshot?.run?.status,
    sandboxProvider: bootstrapMe?.sandboxProvider,
    refreshThread,
    refreshGroupThread: (id) => refreshGroupThreadRef.current(id),
    docked: screenDockActive && !multiviewOpen,
    onUpgrade: () => openSettings("billing"),
    onSendError: (message) => composer.setSendError(message),
  });
  const { computerBot, openComputer } = computerControls;
  const composerOptions = {
    rpc,
    queries,
    spaceId: openSpaceId,
    pageSession: pages.session,
    activeId: active?.id,
    inGroup,
    groupId,
    activeBotId,
    activeGroupId,
    botsRef,
    bootstrapMe,
    pointAsk,
    activeSnapshot,
    navigate,
    refreshBots,
    refreshThreadRef,
    refreshGroupThreadRef,
    updateSnapshot: thread.updateSnapshot,
    terminalRunReceipts,
    computerRef: computerState.computerRef,
    commitComputer,
    clearReadBoundary: read.clearReadBoundary,
    flushPendingBrowserNotifications,
  };
  const composer = useComposerActions(composerOptions);
  const { stopping, sendError, stopRun } = composer;
  const { speakingMessageId, speakMessage, callHoldsSpeaker } = useReadAloud({
    active,
    snapshot,
    callBotId: call?.botId,
    activeBotId,
    sentRunIds: composer.sentRunIds,
    pendingSendBotId: composer.pendingSendBotId,
    openVoiceSettings: () => openSettings("voice"),
  });
  const routineList = useRoutineList({
    rpc,
    queries,
    thread,
    active,
    inGroup,
    activeBotId,
    refreshThread,
    startRoutine,
    runFromList,
    stopRun,
    setSendError: composer.setSendError,
  });
  const openChatSettings = chatSettingsOpener(
    rightPanel,
    userId,
    bootstrapMe?.spaceId,
    openSpaceChat,
    navigate,
  );
  useRightPanelRestore({
    rightPanel,
    userId,
    spaceId: bootstrapMe?.spaceId,
    inGroup,
    panelTarget: inGroup ? activeGroup?.id : active?.id,
    activeId: active?.id,
    routines: thread.routines,
    routinesBotId: thread.routinesBotId,
    searchParams,
    editingRoutineId: editingRoutine?.id,
    restoreRoutine,
    leaveRoutine,
  });
  const rosterDrop = useRosterDrop({
    rpc,
    bots,
    botSections,
    spaces,
    openSpaceId: bootstrapMe?.spaceId,
    reorderRosterBot: roster.reorderRosterBot,
    refreshBots,
    refreshGroupThread: (id) => refreshGroupThreadRef.current(id),
    activeGroupId,
    setSendError: composer.setSendError,
  });

  const openBot = useCallback(
    (id: string, messageId?: string) => {
      multiviewOpenPreference.set(false);
      navigate(messageId ? `/app/${id}?m=${encodeURIComponent(messageId)}` : `/app/${id}`);
    },
    [navigate],
  );
  const openGroup = useCallback(
    (id: string, messageId?: string) => {
      multiviewOpenPreference.set(false);
      navigate(messageId ? `/app/g/${id}?m=${encodeURIComponent(messageId)}` : `/app/g/${id}`);
    },
    [navigate],
  );
  const botNames = useMemo(() => new Map(bots.map((bot) => [bot.id, bot.name])), [bots]);
  const vpn = useComputerVpn({
    rpc,
    spaceId: bootstrapMe?.spaceId ?? shellSpaceId ?? undefined,
    refreshBots,
    openVpnSettings: () => openSettings("vpn"),
    botNames,
    onOpenBotVpn: openBot,
  });
  const [teamVpnChoice, setTeamVpnChoice] = useState<PendingVpnChoice | null>(null);
  const fleetShell = useFleetShell({
    bots,
    vpn,
    multiview,
    openBot,
    openGroup,
    openSpaceChat,
    openComputer,
    currentSpaceId: bootstrapMe?.spaceId,
  });
  const baseTitleRef = useRef("RockHyraxo");
  const urgencyEntries = useMemo(
    () =>
      computeSpaceUrgencyEntries({
        spaces: sidebar.sidebarSpaces,
        snoozeNow,
        dismissedRunErrorIds: composer.dismissedRunErrorIds,
        displayedRunError: composer.displayedRunError,
        activeBotId: active?.id,
        inGroup,
        isVpnBroken: (id) =>
          isBotVpnBroken(vpn.overview?.supported ? vpn.overview.bots[id] : undefined),
      }),
    [
      sidebar.sidebarSpaces,
      snoozeNow,
      vpn.overview,
      composer.dismissedRunErrorIds,
      composer.displayedRunError,
      active?.id,
      inGroup,
    ],
  );
  const urgencyRollup = useMemo(
    () => rollupUrgency(urgencyEntries.map((entry) => entry.urgency)),
    [urgencyEntries],
  );
  const urgentCycleTargets = useMemo(() => urgencyCycleOrder(urgencyEntries), [urgencyEntries]);
  const openAttentionTarget = (spaceId: string, path: string) => {
    multiviewOpenPreference.set(false);
    setMobileSidebarOpen(false);
    openSpaceChat(spaceId, path);
    return true;
  };
  jumpToNextAttentionChatRef.current = () => {
    const cur = inGroup
      ? activeGroup && { kind: "group" as const, id: activeGroup.id }
      : active && { kind: "bot" as const, id: active.id };
    const next = nextAttentionChatRoute(sidebar.unfilteredSidebarGroups, cur ?? null);
    return next ? openAttentionTarget(next.spaceId, next.path) : false;
  };
  cycleUrgentBotRef.current = (step) => {
    const nextId = cycleBotId(urgentCycleTargets, inGroup ? undefined : active?.id, step);
    const target = nextId ? urgentCycleTargets.find((entry) => entry.id === nextId) : undefined;
    return target ? openAttentionTarget(target.spaceId, `/app/${target.id}`) : false;
  };
  useEffect(() => {
    document.title = documentTitleWithUrgency(baseTitleRef.current, urgencyRollup);
    return () => {
      document.title = baseTitleRef.current;
    };
  }, [urgencyRollup]);
  const helpersByBotId = useMemo(
    () => buildHelpersByBotId(fleetShell.fleet.overview),
    [fleetShell.fleet.overview],
  );
  const openHelper = useCallback(
    (item: FleetHelperSummary) => {
      multiviewOpenPreference.set(false);
      const params = new URLSearchParams();
      if (item.sourceMessageId) params.set("helper", item.sourceMessageId);
      if (item.agentId) params.set("agent", item.agentId);
      const query = params.size > 0 ? `?${params.toString()}` : "";
      openSpaceChat(item.spaceId, `/app/${item.botId}${query}`);
    },
    [openSpaceChat],
  );
  const { replyToMessage, quoteMessage, markMessageUnread } = useMessageActions({
    activeId: active?.id,
    groupId,
    replyToMessage: composer.replyToMessage,
    addQuote: composer.addQuote,
    focusComposer,
    quoteBlocked: computerOpen || mobileSidebarOpen || Boolean(isMobileSidebar && panel),
    markBotUnread: read.markBotUnread,
    markGroupUnreadFrom: read.markGroupUnreadFrom,
  });
  const { teachBusy, stopTeaching, refreshActiveTeaching } = useTeaching({
    rpc,
    queries,
    thread,
    activeBotId,
    refreshThreadRef,
    closeComputer: () => setComputerOpen(false),
  });

  const paletteActions = usePaletteActions({
    me: bootstrapMe,
    messagingEnabled: messagingSurfaceEnabled,
    vpnEnabled: Boolean(vpn.overview),
    onNewBot: () => dialogs.setCreateBotOpen(true),
    onNewGroup: () => setPanel("create-group"),
    onNewSection: () => dialogs.setNewSectionTarget({ kind: "empty" }),
    onNewSpace: () => dialogs.setNewSpaceOpen(true),
    onShortcuts: () => setShortcutsOpen(true),
    setOverlay,
    openSettings,
  });
  const { renameSpace, removeSpace, leftSpace } = useSpaceActions({
    alive,
    setSpaces,
    refreshBots,
    bootstrapMe,
    closePanel: () => setPanel(null),
  });

  function openCreatedBot(bot: Bot) {
    roster.addCreatedBot(bot);
    navigate(`/app/${bot.id}`);
    setPanel(null);
  }
  function openAndRefreshBot(bot: Bot) {
    openCreatedBot(bot);
    void bestEffort("refresh bots after opening one", refreshBots());
  }

  const createBot = (input: CreateBotDialogInput, client: RpcClient) =>
    createBotInSpace(input, client, {
      navigationRevision,
      openSpaceChat,
      openCreatedBot,
      refreshBots,
      refreshVpn: vpn.refreshVpn,
      startFocusPrompt: composer.startFocusPrompt,
      closeDialog: () => dialogs.setCreateBotOpen(false),
    });

  const bulkMenuBots =
    bulkSelectedBots.length >= 2 || (bulk.allSelected && bulkSelectedBots.length >= 1)
      ? bulkSelectedBots
      : [];
  const chatMenu = useChatMenu({
    bots,
    groups,
    bulkBots: bulkMenuBots,
    onOpenBulkDialog: setBulkDialog,
    spaces,
    rpc,
    sections: botSections,
    spaceId: bootstrapMe?.spaceId,
    setSpaces,
    refreshBots,
    read,
    snooze,
    dialogs,
    openChatSettings,
    openSpaceChat,
    vpn,
    onTeamVpnConfirm: setTeamVpnChoice,
  });
  if (!initialBotsLoaded && !initialLoadFailed) return <PageLoading />;
  const shell = (
    <ShellBody
      userId={userId}
      sidebar={sidebar}
      computerOpen={computerOpen}
      setComputerOpen={setComputerOpen}
      shellReady={shellReady}
      swipeHandlers={swipeHandlers}
      active={active}
      activeGroup={activeGroup}
      refreshThread={refreshThread}
      bootstrapMe={bootstrapMe}
      setBootstrapMe={setBootstrapMe}
      attachSidebarScrollRef={attachSidebarScrollRef}
      isMobileSidebar={isMobileSidebar}
      mobileSidebarOpen={mobileSidebarOpen}
      setMobileSidebarOpen={setMobileSidebarOpen}
      botsSidebarDensity={botsSidebarDensity}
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
      botSections={botSections}
      spaces={spaces}
      rosterDrop={rosterDrop}
      openSpaceChat={openSpaceChat}
      openSpaceSettings={openSpaceSettings}
      inGroup={inGroup}
      multiview={multiview}
      composer={composer}
      roster={roster}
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
      user={session.data?.user}
      openSettings={openSettings}
      setOverlay={setOverlay}
      orderedVisibleBotIds={orderedVisibleBotIds}
      multiviewOpen={multiviewOpen}
      toggleMultiview={toggleMultiview}
      fleetShell={fleetShell}
      helpersByBotId={helpersByBotId}
      onOpenHelper={openHelper}
      multiviewSpaceId={multiviewSpaceId}
      botsRef={botsRef}
      queries={queries}
      chatPreferences={chatPreferences}
      showToolActivity={showToolActivity}
      computerBot={computerBot}
      openComputer={openComputer}
      selectBot={selectBot}
      openBot={openBot}
      setBots={setBots}
      setGroups={setGroups}
      read={read}
      inbox={inbox}
      groupId={groupId}
      jumpToReplyMessage={jumpToReplyMessage}
      panelCoversChat={panelCoversChat}
      findOpen={findOpen}
      closeFind={closeFind}
      findInputRef={findInputRef}
      focusComposer={focusComposer}
      voiceStatus={voiceStatus}
      voiceCall={voiceCall}
      voice={voice}
      pages={pages}
      pointAsk={pointAsk}
      helper={helper}
      composerOptions={composerOptions}
      onCallBack={onCallBack}
      sideChats={sideChats}
      paging={paging}
      stopping={stopping}
      openApprovalSettings={openApprovalSettings}
      call={call}
      chatPanelOpen={chatPanelOpen}
      toggleChatPanel={toggleChatPanel}
      screenDockActive={screenDockActive}
      screenDockOn={screenDockOn}
      computerState={computerState}
      computerControls={computerControls}
      composerRunning={composerRunning}
      enterToSend={enterToSend}
      userBubble={userBubble}
      modelShortcuts={modelShortcuts}
      view={view}
      composerMentionTargets={composerMentionTargets}
      agentSkills={agentSkills}
      refreshAgentSkills={refreshAgentSkills}
      openChatSettings={openChatSettings}
      setModelFocusRequest={setModelFocusRequest}
      showNewBotPrompt={showNewBotPrompt}
      thread={thread}
      scrollRequest={scrollRequest}
      clearScrollRequest={clearScrollRequest}
      replyToMessage={replyToMessage}
      markMessageUnread={markMessageUnread}
      quoteMessage={quoteMessage}
      registerQuoteShortcut={registerQuoteShortcut}
      refreshActiveThread={refreshActiveThread}
      addSkillRoutine={addSkillRoutine}
      speakingMessageId={speakingMessageId}
      callHoldsSpeaker={callHoldsSpeaker}
      speakMessage={speakMessage}
      openImportSetup={openImportSetup}
      openAgentImport={openAgentImport}
      panel={panel}
      refreshGroupThread={refreshGroupThread}
      setPanelCoversChat={setPanelCoversChat}
      setPanelOverlays={setPanelOverlays}
      routineList={routineList}
      routineEditorProps={routineEditorProps}
      modelFocusRequest={modelFocusRequest}
      alive={alive}
      createBot={createBot}
      deleteRoutineDialogProps={deleteRoutineDialogProps}
      paletteActions={paletteActions}
      overlay={overlay}
      activeBotId={activeBotId}
      messagingSurfaceEnabled={messagingSurfaceEnabled}
      setFooterLogos={setFooterLogos}
      openAndRefreshBot={openAndRefreshBot}
      settingsSpace={settingsSpace}
      settingsSpaceId={settingsSpaceId}
      renameSpace={renameSpace}
      removeSpace={removeSpace}
      leftSpace={leftSpace}
      refetchSession={() => session.refetch({ query: { disableCookieCache: true } })}
      peerConversation={peerConversation}
      setPeerConversation={setPeerConversation}
      botNames={botNames}
      teamVpnChoice={teamVpnChoice}
      setTeamVpnChoice={setTeamVpnChoice}
      bulkDialog={bulkDialog}
      setBulkDialog={setBulkDialog}
      shortcutsOpen={shortcutsOpen}
      setShortcutsOpen={setShortcutsOpen}
      recordingSkill={recordingSkill}
      teachBusy={teachBusy}
      sendError={sendError}
      stopTeaching={stopTeaching}
      stopRun={stopRun}
      refreshActiveTeaching={refreshActiveTeaching}
    />
  );

  return (
    <SpaceRpcProvider spaceId={openSpaceId}>
      <InboundOriginProvider value={bootstrapMe?.inboundOrigin}>
        <PagesProvider value={pages}>{shell}</PagesProvider>
      </InboundOriginProvider>
    </SpaceRpcProvider>
  );
}
