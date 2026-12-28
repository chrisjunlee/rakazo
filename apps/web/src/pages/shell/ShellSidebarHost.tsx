import type { Bot, BotSection, Me } from "@rakazo/contracts";
import type { ComponentProps } from "react";
import { desktopBridge } from "../../lib/platform/desktop";
import { multiviewOpenPreference } from "../../lib/preferences/multiview-pref";
import type { RpcClient } from "../../lib/query/rpc";
import { ArchivedChats } from "./sidebar/archived-chats";
import { ShellSidebar } from "./sidebar/shell-sidebar";
import { SidebarRoster } from "./sidebar/sidebar-roster";
import { SnoozedChats } from "./sidebar/snoozed-chats";

type SidebarProps = ComponentProps<typeof ShellSidebar>;
type RosterProps = ComponentProps<typeof SidebarRoster>;
type SnoozedProps = ComponentProps<typeof SnoozedChats>;
type ArchivedProps = ComponentProps<typeof ArchivedChats>;

export function ShellSidebarHost({
  scrollRef,
  isMobile,
  mobileOpen,
  setMobileOpen,
  density,
  sidebar,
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
  sidebarGroups,
  bootstrapMe,
  botSections,
  spaces,
  rosterDrop,
  openSpaceChat,
  openSpaceSettings,
  pins,
  changelog,
  inGroup,
  active,
  activeGroup,
  selectedBotIds,
  dismissedRunErrorIds,
  displayedRunError,
  reorderRosterBot,
  activeSnapshot,
  bulk,
  vpn,
  snoozed,
  snoozeNow,
  snooze,
  archivedBots,
  archivedGroups,
  rpc,
  refreshBots,
  footerLogos,
  user,
  setFilter,
  billingEnabled,
  openTemplates,
  openSettings,
  setOverlay,
  hasSelectableBots,
  multiviewOpen,
  onToggleMultiview,
  fleetTicker,
  helpersByBotId,
  onOpenHelper,
}: {
  scrollRef: SidebarProps["scrollRef"];
  isMobile: boolean;
  mobileOpen: boolean;
  setMobileOpen: SidebarProps["setMobileOpen"];
  density: SidebarProps["density"];
  sidebar: {
    collapsed: boolean;
    mini: boolean;
    setCollapsedPref: SidebarProps["setCollapsedPref"];
    sidebarGroups: RosterProps["sidebarGroups"];
    snoozed: SnoozedProps["snoozed"];
    inbox: RosterProps["inbox"];
  };
  createMenuOpen: boolean;
  setCreateMenuOpen: SidebarProps["setCreateMenuOpen"];
  search: SidebarProps["search"];
  bots: Bot[];
  groups: SidebarProps["groups"];
  collapsedSidebarSections: SidebarProps["collapsedSidebarSections"];
  toggleSidebarSection: SidebarProps["toggleSidebarSection"];
  setPanel: SidebarProps["setPanel"];
  navigate: SidebarProps["navigate"];
  dialogs: {
    setNewSpaceOpen: SidebarProps["setNewSpaceOpen"];
    setCreateBotOpen: SidebarProps["setCreateBotOpen"];
    setNewSectionTarget: (
      target:
        | { kind: "empty" }
        | { kind: "subsection"; parentSection: BotSection; spaceId: string }
        | null,
    ) => void;
    setRenameSectionTarget: RosterProps["setRenameSectionTarget"];
    setDeleteSectionTarget: RosterProps["setDeleteSectionTarget"];
    setDeleteTarget: ArchivedProps["setDeleteTarget"];
    setDeleteGroupTarget: ArchivedProps["setDeleteGroupTarget"];
  };
  chatMenu: SidebarProps["chatMenu"];
  sidebarGroups?: RosterProps["sidebarGroups"];
  bootstrapMe: Me | null | undefined;
  botSections: RosterProps["botSections"];
  spaces: RosterProps["spaces"];
  rosterDrop: {
    rosterDropKey: RosterProps["rosterDropKey"];
    setRosterDropKey: RosterProps["setRosterDropKey"];
    rosterDropAction: RosterProps["rosterDropAction"];
    applyRosterDrop: RosterProps["applyRosterDrop"];
    draggedBotId: RosterProps["draggedBotId"];
    setDraggedBotId: RosterProps["setDraggedBotId"];
    draggedSection: RosterProps["draggedSection"];
    setDraggedSection: RosterProps["setDraggedSection"];
    canDropSectionOn: RosterProps["canDropSectionOn"];
    dropSectionOn: RosterProps["dropSectionOn"];
    canReorderSection: RosterProps["canReorderSection"];
    reorderSection: RosterProps["reorderSection"];
  };
  openSpaceChat: RosterProps["openSpaceChat"];
  openSpaceSettings: RosterProps["openSpaceSettings"];
  pins: SidebarProps["pins"];
  changelog: SidebarProps["changelog"];
  inGroup: boolean;
  active: Bot | undefined;
  activeGroup: RosterProps["activeGroup"];
  selectedBotIds: RosterProps["selectedBotIds"];
  dismissedRunErrorIds: RosterProps["dismissedRunErrorIds"];
  displayedRunError: RosterProps["displayedRunError"];
  reorderRosterBot: RosterProps["reorderRosterBot"];
  activeSnapshot: RosterProps["activeSnapshot"];
  bulk: SidebarProps["bulk"];
  vpn: RosterProps["vpn"];
  snoozed?: SnoozedProps["snoozed"];
  snoozeNow: number;
  snooze: SnoozedProps["snooze"];
  archivedBots: Bot[];
  archivedGroups: SidebarProps["groups"];
  rpc: RpcClient;
  refreshBots: ArchivedProps["refreshBots"];
  footerLogos: SidebarProps["footerLogos"];
  user: SidebarProps["user"];
  setFilter: RosterProps["setFilter"];
  billingEnabled: boolean;
  openTemplates: () => void;
  openSettings: SidebarProps["openSettings"];
  setOverlay: (next: { kind: "integrations" | "skills" | "import" }) => void;
  hasSelectableBots: boolean;
  multiviewOpen: boolean;
  onToggleMultiview: () => void;
  fleetTicker: SidebarProps["fleetTicker"];
  helpersByBotId?: RosterProps["helpersByBotId"];
  onOpenHelper?: RosterProps["onOpenHelper"];
}) {
  return (
    <ShellSidebar
      scrollRef={scrollRef}
      isMobile={isMobile}
      mobileOpen={mobileOpen}
      setMobileOpen={setMobileOpen}
      density={density}
      collapsed={sidebar.collapsed}
      mini={sidebar.mini}
      setCollapsedPref={sidebar.setCollapsedPref}
      createMenuOpen={createMenuOpen}
      setCreateMenuOpen={setCreateMenuOpen}
      search={search}
      bots={bots}
      groups={groups}
      collapsedSidebarSections={collapsedSidebarSections}
      toggleSidebarSection={toggleSidebarSection}
      setPanel={setPanel}
      navigate={navigate}
      openNewSection={() => dialogs.setNewSectionTarget({ kind: "empty" })}
      setNewSpaceOpen={dialogs.setNewSpaceOpen}
      setCreateBotOpen={dialogs.setCreateBotOpen}
      chatMenu={chatMenu}
      pins={pins}
      roster={
        <SidebarRoster
          mini={sidebar.mini}
          searching={Boolean(search.query.trim())}
          inbox={sidebar.inbox}
          setFilter={setFilter}
          sidebarGroups={sidebarGroups ?? sidebar.sidebarGroups}
          collapsedSidebarSections={collapsedSidebarSections}
          bootstrapMe={bootstrapMe}
          botSections={botSections}
          spaces={spaces}
          rosterDropKey={rosterDrop.rosterDropKey}
          setRosterDropKey={rosterDrop.setRosterDropKey}
          rosterDropAction={rosterDrop.rosterDropAction}
          applyRosterDrop={rosterDrop.applyRosterDrop}
          openSpaceChat={(spaceId, path) => {
            multiviewOpenPreference.set(false);
            openSpaceChat(spaceId, path);
          }}
          openSpaceSettings={openSpaceSettings}
          setNewSectionTarget={dialogs.setNewSectionTarget}
          setRenameSectionTarget={dialogs.setRenameSectionTarget}
          setDeleteSectionTarget={dialogs.setDeleteSectionTarget}
          toggleSidebarSection={toggleSidebarSection}
          inGroup={inGroup}
          active={active}
          activeGroup={activeGroup}
          selectedBotIds={selectedBotIds}
          botsSidebarDensity={density}
          dismissedRunErrorIds={dismissedRunErrorIds}
          displayedRunError={displayedRunError}
          draggedBotId={rosterDrop.draggedBotId}
          setDraggedBotId={rosterDrop.setDraggedBotId}
          draggedSection={rosterDrop.draggedSection}
          setDraggedSection={rosterDrop.setDraggedSection}
          canDropSectionOn={rosterDrop.canDropSectionOn}
          dropSectionOn={rosterDrop.dropSectionOn}
          canReorderSection={rosterDrop.canReorderSection}
          reorderSection={rosterDrop.reorderSection}
          chatMenu={chatMenu}
          reorderRosterBot={reorderRosterBot}
          activeSnapshot={activeSnapshot}
          bulk={bulk}
          vpn={vpn}
          helpersByBotId={helpersByBotId}
          onOpenHelper={onOpenHelper}
        />
      }
      archived={
        <>
          <SnoozedChats
            snoozed={snoozed ?? sidebar.snoozed}
            showSpaceSearch={search.showSpaceSearch}
            now={snoozeNow}
            snooze={snooze}
            openSpaceChat={openSpaceChat}
          />
          <ArchivedChats
            archivedBots={archivedBots}
            archivedGroups={archivedGroups}
            showSpaceSearch={search.showSpaceSearch}
            rpc={rpc}
            refreshBots={refreshBots}
            setDeleteTarget={dialogs.setDeleteTarget}
            setDeleteGroupTarget={dialogs.setDeleteGroupTarget}
          />
        </>
      }
      footerLogos={footerLogos}
      user={user}
      changelog={changelog}
      billingEnabled={billingEnabled}
      openTemplates={openTemplates}
      navLinks={desktopBridge() ? [] : (bootstrapMe?.navLinks ?? [])}
      openSettings={openSettings}
      openIntegrations={() => setOverlay({ kind: "integrations" })}
      openSkills={() => setOverlay({ kind: "skills" })}
      openAgentImport={() => setOverlay({ kind: "import" })}
      openSpaceChat={openSpaceChat}
      bulk={bulk}
      hasSelectableBots={hasSelectableBots}
      multiviewOpen={multiviewOpen}
      onToggleMultiview={onToggleMultiview}
      fleetTicker={fleetTicker}
    />
  );
}
