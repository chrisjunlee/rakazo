import type { Bot } from "@rakazo/contracts";
import { Suspense, useCallback, useState } from "react";
import { lazyComponent } from "../../../lib/platform/preload-recovery";
import { multiviewOpenPreference } from "../../../lib/preferences/multiview-pref";
import type { createSpaceRpc } from "../../../lib/query/rpc";
import type { MultiviewTiles } from "../multiview/use-multiview-tiles";
import type { ComputerVpnController } from "../use-computer-vpn";
import { FleetStatusTicker } from "./FleetStatusTicker";
import { useFleetInbox } from "./use-fleet-inbox";
import { useFleetOverview } from "./use-fleet-overview";

const MissionControlModal = lazyComponent(() =>
  import("./MissionControlModal").then((module) => module.MissionControlModal),
);
const ApprovalsInboxDrawer = lazyComponent(() =>
  import("./ApprovalsInboxDrawer").then((module) => module.ApprovalsInboxDrawer),
);

/**
 * Coordinates Fleet Mission Control, Multiview / Fleet Wall shortcut, and the Needs You Inbox
 * for the active shell without bloating Shell.tsx.
 */
export function useFleetShell({
  bots,
  vpn,
  multiview,
  openBot,
  openGroup,
  openSpaceChat,
  openComputer,
  currentSpaceId,
}: {
  bots: readonly Bot[];
  vpn?: ComputerVpnController;
  multiview: MultiviewTiles;
  openBot: (botId: string, messageId?: string) => void;
  openGroup: (groupId: string, messageId?: string) => void;
  openSpaceChat: (spaceId: string, path: string) => void;
  openComputer: (botId?: string, takeControl?: boolean) => Promise<boolean>;
  currentSpaceId: string | undefined;
}) {
  const [missionOpen, setMissionOpen] = useState(false);
  const [inboxOpen, setInboxOpen] = useState(false);

  const fleet = useFleetOverview({ enabled: true, bots, vpn });
  const inbox = useFleetInbox({ enabled: true });

  const openFleetWall = useCallback(() => {
    multiviewOpenPreference.set(true);
  }, []);

  const jumpToChat = useCallback(
    (botId: string, spaceId?: string, groupId?: string, messageId?: string) => {
      if (!botId && !groupId) return;
      multiviewOpenPreference.set(false);
      const basePath = groupId ? `/app/g/${groupId}` : `/app/${botId}`;
      const path = messageId ? `${basePath}?m=${encodeURIComponent(messageId)}` : basePath;
      if (spaceId && currentSpaceId && spaceId !== currentSpaceId) {
        openSpaceChat(spaceId, path);
      } else if (groupId) {
        openGroup(groupId, messageId);
      } else {
        openBot(botId, messageId);
      }
    },
    [currentSpaceId, openBot, openGroup, openSpaceChat],
  );

  const openInMultiview = useCallback(
    (botId: string) => {
      multiview.updateConfig((prev) => {
        const nextIds = prev.tileBotIds.includes(botId)
          ? prev.tileBotIds
          : [botId, ...prev.tileBotIds].slice(0, 4);
        return {
          ...prev,
          tileBotIds: nextIds,
        };
      });
      multiviewOpenPreference.set(true);
    },
    [multiview],
  );

  const takeoverBot = useCallback(
    (botId: string, spaceId?: string) => {
      if (spaceId && currentSpaceId && spaceId !== currentSpaceId) {
        multiviewOpenPreference.set(false);
        openSpaceChat(spaceId, `/app/${botId}`);
        return;
      }
      void openComputer(botId, true);
    },
    [currentSpaceId, openComputer, openSpaceChat],
  );

  const ticker = (
    <FleetStatusTicker
      overview={fleet.overview}
      inboxCount={inbox.items.length}
      onOpenMissionControl={() => setMissionOpen(true)}
      onOpenFleetWall={openFleetWall}
      onOpenInbox={() => setInboxOpen(true)}
    />
  );

  return {
    ticker,
    missionOpen,
    setMissionOpen,
    inboxOpen,
    setInboxOpen,
    fleet,
    inbox,
    jumpToChat,
    openInMultiview,
    takeoverBot,
  };
}

export function FleetOverlays({
  fleetShell,
  bots,
  rpc,
}: {
  fleetShell: ReturnType<typeof useFleetShell>;
  bots: readonly Bot[];
  rpc: ReturnType<typeof createSpaceRpc>;
}) {
  return (
    <Suspense fallback={null}>
      {fleetShell.missionOpen ? (
        <MissionControlModal
          open={fleetShell.missionOpen}
          onOpenChange={fleetShell.setMissionOpen}
          overview={fleetShell.fleet.overview}
          loading={fleetShell.fleet.loading}
          bots={bots}
          rpc={rpc}
          onRefresh={fleetShell.fleet.refresh}
          onJumpToChat={fleetShell.jumpToChat}
          onOpenInMultiview={fleetShell.openInMultiview}
        />
      ) : null}
      {fleetShell.inboxOpen ? (
        <ApprovalsInboxDrawer
          open={fleetShell.inboxOpen}
          onOpenChange={fleetShell.setInboxOpen}
          items={fleetShell.inbox.items}
          loading={fleetShell.inbox.loading}
          onRefresh={fleetShell.inbox.refresh}
          onItemsResolved={(resolvedIds) => {
            const resolved = new Set(resolvedIds);
            fleetShell.inbox.setItems((prev) => prev.filter((item) => !resolved.has(item.id)));
          }}
          onJumpToChat={fleetShell.jumpToChat}
          onTakeoverBot={fleetShell.takeoverBot}
        />
      ) : null}
    </Suspense>
  );
}
