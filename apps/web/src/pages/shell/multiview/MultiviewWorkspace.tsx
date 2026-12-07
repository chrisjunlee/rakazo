import { useLingui } from "@lingui/react/macro";
import type { Bot, Me } from "@rakazo/contracts";
import { Button, cn } from "@rakazo/ui-web";
import {
  Columns3,
  Columns4,
  LayoutGrid,
  Menu,
  MessageSquareText,
  PanelLeft,
  PanelTop,
  PictureInPicture2,
  Plus,
  X,
} from "lucide-react";
import type { TouchEvent as ReactTouchEvent, RefObject } from "react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { WindowChrome } from "../../../components/WindowChrome";
import { desktopBridge, windowChromeKind } from "../../../lib/platform/desktop";
import type { SpaceQueries } from "../../../lib/query/query";
import type { createSpaceRpc } from "../../../lib/query/rpc";
import { MultiviewDropTarget, useRosterDraggedBotId } from "./MultiviewDropTarget";
import { MultiviewTile } from "./MultiviewTile";
import type { MultiviewCount, MultiviewSpaceConfig } from "./multiview-state";
import {
  MULTIVIEW_MAX_TILES,
  mobileMultiviewPageCount,
  removeMultiviewTile,
  resizeMultiviewTiles,
  swapMultiviewTile,
  visibleMobileTileIds,
  withChatHeight,
} from "./multiview-state";
import type { MultiviewTiles } from "./use-multiview-tiles";
import "./multiview.css";

/** Four tiles in a row once the workspace is wide enough, two by two below that. */
const FOUR_COLUMNS =
  "md:grid-cols-2 md:grid-rows-2 @min-[60rem]/multiview:grid-cols-4 @min-[60rem]/multiview:grid-rows-1";

/**
 * Workspace mode showing 2-4 bot computers simultaneously on desktop (and max 2 at once on mobile)
 * with live screens, per-tile controls, and compact mini chats underneath.
 */
export function MultiviewWorkspace({
  spaceId,
  isMobile,
  drawerOpen,
  covered,
  bots,
  botsRef,
  archivedBots,
  activeBotId,
  rpc,
  queries,
  meId,
  streamReplies,
  showToolActivity,
  sandboxProvider,
  maximizedBotId,
  onOpenNavigation,
  onMaximize,
  onOpenFullChat,
  onOpenBot,
  onCreateBot,
  onExit,
  refreshBots,
  onBotUpdated,
  onUpgrade,
  onSeen,
  tiles,
  modelPicker,
  onDropFiles,
}: {
  spaceId: string;
  isMobile: boolean;
  drawerOpen: boolean;
  covered: boolean;
  bots: Bot[];
  botsRef: RefObject<Bot[]>;
  archivedBots: Bot[];
  activeBotId: string | undefined;
  rpc: ReturnType<typeof createSpaceRpc>;
  queries: SpaceQueries;
  meId: string | undefined;
  streamReplies: boolean;
  showToolActivity: boolean;
  sandboxProvider: Me["sandboxProvider"] | undefined;
  maximizedBotId: string | null;
  onOpenNavigation: () => void;
  onMaximize: (botId: string) => void;
  onOpenFullChat: (botId: string) => void;
  onOpenBot: (botId: string) => void;
  onCreateBot: () => void;
  onExit: () => void;
  refreshBots: (includeArchived?: boolean) => Promise<void>;
  onBotUpdated: (updated: Bot) => void;
  onUpgrade: () => void;
  /** A tile's chat showed an unread reply. */
  onSeen: (botId: string) => void;
  tiles: MultiviewTiles;
  /** The model and effort picker each tile shows; null when the chat picker setting is off. */
  modelPicker: { onConnect: () => void } | null;
  onDropFiles?: (bot: Bot, files: FileList) => void;
}) {
  const { t } = useLingui();
  const { config, tileIds, updateConfig } = tiles;
  const [mobilePage, setMobilePage] = useState(0);
  const swipeStart = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    setMobilePage(0);
  }, [spaceId]);

  const botsById = useMemo(() => new Map(bots.map((bot) => [bot.id, bot])), [bots]);
  const liveBots = useMemo(() => bots.filter((bot) => !bot.archivedAt), [bots]);
  const liveBotCount = liveBots.length;
  const draggedBotId = useRosterDraggedBotId();
  // The sidebar also lists other Spaces' bots, which have no tile here.
  const droppedBot = draggedBotId ? botsById.get(draggedBotId) : undefined;
  const droppableBotId = droppedBot && !droppedBot.archivedAt ? droppedBot.id : null;

  const mobilePages = mobileMultiviewPageCount(tileIds.length);
  const clampedMobilePage = mobilePage >= mobilePages ? 0 : mobilePage;
  const visibleIds = isMobile ? visibleMobileTileIds(tileIds, clampedMobilePage) : tileIds;
  const visibleBots = useMemo(
    () => visibleIds.map((id) => botsById.get(id)).filter((bot): bot is Bot => Boolean(bot)),
    [visibleIds, botsById],
  );

  const updateConfigRef = useRef(updateConfig);
  updateConfigRef.current = updateConfig;
  const tileIdsRef = useRef(tileIds);
  tileIdsRef.current = tileIds;

  const toggleScreenByBot = useCallback((botId: string) => {
    updateConfigRef.current((prev) => ({
      ...prev,
      closedScreens: prev.closedScreens.includes(botId)
        ? prev.closedScreens.filter((id) => id !== botId)
        : [...prev.closedScreens, botId],
    }));
  }, []);

  const changeChatHeightByBot = useCallback((botId: string, height: number | undefined) => {
    updateConfigRef.current((prev) => ({
      ...prev,
      chatHeights: withChatHeight(prev.chatHeights, botId, height),
    }));
  }, []);

  const swapBotAtSlot = useCallback((slotIndex: number, nextBotId: string) => {
    updateConfigRef.current((prev) => ({
      ...prev,
      tileBotIds: swapMultiviewTile(tileIdsRef.current, slotIndex, nextBotId),
    }));
  }, []);

  const removeTileByBot = useCallback((botId: string) => {
    updateConfigRef.current((prev) => ({
      ...prev,
      tileBotIds: removeMultiviewTile(tileIdsRef.current, botId),
    }));
  }, []);

  const macChrome = windowChromeKind(desktopBridge()) === "darwin";

  function onTouchStart(event: ReactTouchEvent<HTMLDivElement>) {
    if (!isMobile || mobilePages <= 1) return;
    const touch = event.touches[0];
    if (touch) swipeStart.current = { x: touch.clientX, y: touch.clientY };
  }

  function onTouchEnd(event: ReactTouchEvent<HTMLDivElement>) {
    const start = swipeStart.current;
    swipeStart.current = null;
    if (!start || !isMobile || mobilePages <= 1) return;
    const touch = event.changedTouches[0];
    if (!touch) return;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Math.abs(dx) < 56 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
    setMobilePage((page) => (dx < 0 ? Math.min(mobilePages - 1, page + 1) : Math.max(0, page - 1)));
  }

  const chats = config.layout !== "screens";
  // A container query, not a viewport breakpoint: crossing one restyles the whole app mid-resize.
  const desktopGridClass = chats
    ? visibleBots.length >= 4
      ? FOUR_COLUMNS
      : visibleBots.length === 3
        ? "md:grid-cols-3"
        : visibleBots.length === 2
          ? "md:grid-cols-2"
          : "md:grid-cols-1"
    : visibleBots.length <= 1
      ? "md:grid-cols-1"
      : visibleBots.length === 2
        ? "md:grid-cols-2"
        : visibleBots.length === 3
          ? config.threeLayout === "featured"
            ? "md:grid-cols-2 md:grid-rows-2"
            : "md:grid-cols-3"
          : config.fourLayout === "columns"
            ? FOUR_COLUMNS
            : "md:grid-cols-2 md:grid-rows-2";
  // Tiles side by side in columns: each screen sits at the top at its own shape, chat below.
  const screensInColumns =
    !chats &&
    !isMobile &&
    ((visibleBots.length === 3 && config.threeLayout === "columns") ||
      (visibleBots.length === 4 && config.fourLayout === "columns"));

  return (
    <main
      data-testid="multiview-workspace"
      aria-hidden={drawerOpen || undefined}
      inert={drawerOpen || covered}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
      className="@container/multiview relative flex min-h-0 min-w-0 flex-1 flex-col bg-background"
    >
      <header className="app-drag flex shrink-0 items-center justify-between gap-2 border-b border-border/70 px-3 py-2 md:px-4">
        <div className="flex min-w-0 items-center gap-2">
          {macChrome ? <WindowChrome className="md:hidden" /> : null}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t`Open navigation`}
            onClick={onOpenNavigation}
            className="app-no-drag md:hidden"
          >
            <Menu size={17} strokeWidth={1.8} />
          </Button>
          <span className="inline-flex items-center gap-1.5 text-body font-semibold text-foreground">
            <LayoutGrid size={16} strokeWidth={1.9} aria-hidden="true" />
            <span>{t`Multiview`}</span>
          </span>
        </div>

        <div className="app-no-drag flex items-center gap-1.5">
          {!isMobile && liveBotCount >= 2 ? (
            <fieldset
              aria-label={t`Computers shown`}
              className="m-0 inline-flex items-center gap-0.5 rounded-full border-0 bg-muted/70 p-0.5"
            >
              {([2, 3, 4] as const satisfies readonly MultiviewCount[]).map((count) => {
                if (liveBotCount < count) return null;
                const activeCount = tileIds.length === count;
                return (
                  <Button
                    key={count}
                    type="button"
                    variant={activeCount ? "secondary" : "ghost"}
                    size="xs"
                    aria-pressed={activeCount}
                    onClick={() =>
                      updateConfig((prev) => ({
                        ...prev,
                        tileBotIds: resizeMultiviewTiles(tileIds, count, bots, activeBotId),
                      }))
                    }
                    className="rounded-full"
                  >
                    {count}
                  </Button>
                );
              })}
              {tileIds.length === 3 && !chats ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={
                    config.threeLayout === "columns"
                      ? t`Switch to 1 featured + 2 layout`
                      : t`Switch to 3 columns`
                  }
                  onClick={() =>
                    updateConfig((prev) => ({
                      ...prev,
                      threeLayout: prev.threeLayout === "columns" ? "featured" : "columns",
                    }))
                  }
                  className="rounded-full text-muted-foreground"
                >
                  {config.threeLayout === "columns" ? (
                    <PanelLeft size={13} aria-hidden="true" />
                  ) : (
                    <Columns3 size={13} aria-hidden="true" />
                  )}
                </Button>
              ) : null}
              {tileIds.length === 4 && !chats ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={
                    config.fourLayout === "columns" ? t`Switch to 2 by 2` : t`Switch to 4 columns`
                  }
                  onClick={() =>
                    updateConfig((prev) => ({
                      ...prev,
                      fourLayout: prev.fourLayout === "columns" ? "grid" : "columns",
                    }))
                  }
                  className="rounded-full text-muted-foreground"
                >
                  {config.fourLayout === "columns" ? (
                    <LayoutGrid size={13} aria-hidden="true" />
                  ) : (
                    <Columns4 size={13} aria-hidden="true" />
                  )}
                </Button>
              ) : null}
            </fieldset>
          ) : null}

          {isMobile && mobilePages > 1 ? (
            <fieldset
              aria-label={t`Screen page`}
              className="m-0 inline-flex items-center gap-0.5 rounded-full border-0 bg-muted/70 p-0.5"
            >
              <Button
                type="button"
                variant={clampedMobilePage === 0 ? "secondary" : "ghost"}
                size="xs"
                aria-pressed={clampedMobilePage === 0}
                onClick={() => setMobilePage(0)}
                className="rounded-full"
              >
                {t`1, 2`}
              </Button>
              <Button
                type="button"
                variant={clampedMobilePage === 1 ? "secondary" : "ghost"}
                size="xs"
                aria-pressed={clampedMobilePage === 1}
                onClick={() => setMobilePage(1)}
                className="rounded-full"
              >
                {tileIds.length === 3 ? t`3` : t`3, 4`}
              </Button>
            </fieldset>
          ) : null}
        </div>

        <div className="app-no-drag flex items-center gap-1.5">
          <fieldset
            aria-label={t`Layout`}
            className="m-0 inline-flex items-center gap-0.5 rounded-full border-0 bg-muted/70 p-0.5"
          >
            {(
              [
                ["screens", t`Large screens`, PanelTop],
                ["chats", t`Large chats`, PictureInPicture2],
                ["text", t`Text only`, MessageSquareText],
              ] as const
            ).map(([layout, label, Icon]) => (
              <Button
                key={layout}
                type="button"
                variant={config.layout === layout ? "secondary" : "ghost"}
                size="icon-xs"
                aria-label={label}
                title={label}
                aria-pressed={config.layout === layout}
                onClick={() => updateConfig((prev) => ({ ...prev, layout }))}
                className="rounded-full"
              >
                <Icon size={13} aria-hidden="true" />
              </Button>
            ))}
          </fieldset>
          {!isMobile && tileIds.length < MULTIVIEW_MAX_TILES && liveBotCount > tileIds.length ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t`Add computer tile`}
              onClick={() =>
                updateConfig((prev) => ({
                  ...prev,
                  tileBotIds: resizeMultiviewTiles(
                    tileIds,
                    Math.min(MULTIVIEW_MAX_TILES, tileIds.length + 1) as MultiviewCount,
                    bots,
                    activeBotId,
                  ),
                }))
              }
            >
              <Plus size={16} strokeWidth={1.9} aria-hidden="true" />
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="exit-multiview"
            aria-label={t`Exit Multiview`}
            onClick={onExit}
            className="gap-1 text-muted-foreground hover:text-foreground"
          >
            <X size={15} strokeWidth={1.9} aria-hidden="true" />
            <span className="hidden sm:inline">{t`Exit`}</span>
          </Button>
        </div>
      </header>

      {liveBots.length === 0 ? (
        <div className="grid flex-1 place-items-center p-6 text-center">
          <div className="flex flex-col items-center gap-3">
            <p className="text-body text-muted-foreground">{t`Create a bot to open its computer here.`}</p>
            <Button type="button" onClick={onCreateBot}>
              <Plus size={16} aria-hidden="true" />
              <span>{t`New bot`}</span>
            </Button>
          </div>
        </div>
      ) : (
        <div
          className={cn(
            "grid min-h-0 flex-1 grid-cols-1 gap-2.5 overflow-hidden p-2.5 md:gap-3 md:p-3",
            visibleBots.length === 2 && isMobile && "grid-rows-2",
            desktopGridClass,
          )}
        >
          {visibleBots.map((bot, visibleIndex) => {
            const slotIndex = isMobile ? clampedMobilePage * 2 + visibleIndex : visibleIndex;
            const featured =
              !isMobile &&
              visibleBots.length === 3 &&
              config.threeLayout === "featured" &&
              visibleIndex === 0;
            return (
              <MultiviewTileSlot
                key={bot.id}
                bot={bot}
                slotIndex={slotIndex}
                featured={featured}
                bots={bots}
                botsRef={botsRef}
                archivedBots={archivedBots}
                rpc={rpc}
                queries={queries}
                meId={meId}
                streamReplies={streamReplies}
                showToolActivity={showToolActivity}
                sandboxProvider={sandboxProvider}
                maximizedHere={maximizedBotId === bot.id}
                isMobile={isMobile}
                layout={config.layout}
                screenOnTop={screensInColumns}
                screenClosed={config.closedScreens.includes(bot.id)}
                chatHeight={config.chatHeights[bot.id]}
                canRemove={tileIds.length > 2}
                outOfSight={drawerOpen || covered || maximizedBotId !== null}
                droppableBotId={droppableBotId}
                modelPicker={modelPicker}
                onToggleScreenByBot={toggleScreenByBot}
                onChangeChatHeightByBot={changeChatHeightByBot}
                onSwapBotAtSlot={swapBotAtSlot}
                onRemoveTileByBot={removeTileByBot}
                onMaximize={onMaximize}
                onOpenFullChat={onOpenFullChat}
                onOpenBot={onOpenBot}
                refreshBots={refreshBots}
                onBotUpdated={onBotUpdated}
                onUpgrade={onUpgrade}
                onSeen={onSeen}
                onDropFiles={onDropFiles}
              />
            );
          })}
        </div>
      )}
    </main>
  );
}

const MultiviewTileSlot = memo(function MultiviewTileSlot({
  bot,
  slotIndex,
  featured,
  bots,
  botsRef,
  archivedBots,
  rpc,
  queries,
  meId,
  streamReplies,
  showToolActivity,
  sandboxProvider,
  maximizedHere,
  isMobile,
  layout,
  screenOnTop,
  screenClosed,
  chatHeight,
  canRemove,
  outOfSight,
  droppableBotId,
  modelPicker,
  onToggleScreenByBot,
  onChangeChatHeightByBot,
  onSwapBotAtSlot,
  onRemoveTileByBot,
  onMaximize,
  onOpenFullChat,
  onOpenBot,
  refreshBots,
  onBotUpdated,
  onUpgrade,
  onSeen,
  onDropFiles,
}: {
  bot: Bot;
  slotIndex: number;
  featured: boolean;
  bots: Bot[];
  botsRef: RefObject<Bot[]>;
  archivedBots: Bot[];
  rpc: ReturnType<typeof createSpaceRpc>;
  queries: SpaceQueries;
  meId: string | undefined;
  streamReplies: boolean;
  showToolActivity: boolean;
  sandboxProvider: Me["sandboxProvider"] | undefined;
  maximizedHere: boolean;
  isMobile: boolean;
  layout: MultiviewSpaceConfig["layout"];
  screenOnTop: boolean;
  screenClosed: boolean;
  chatHeight: number | undefined;
  canRemove: boolean;
  outOfSight: boolean;
  droppableBotId: string | null;
  modelPicker: { onConnect: () => void } | null;
  onToggleScreenByBot: (botId: string) => void;
  onChangeChatHeightByBot: (botId: string, height: number | undefined) => void;
  onSwapBotAtSlot: (slotIndex: number, nextBotId: string) => void;
  onRemoveTileByBot: (botId: string) => void;
  onMaximize: (botId: string) => void;
  onOpenFullChat: (botId: string) => void;
  onOpenBot: (botId: string) => void;
  refreshBots: (includeArchived?: boolean) => Promise<void>;
  onBotUpdated: (updated: Bot) => void;
  onUpgrade: () => void;
  onSeen: (botId: string) => void;
  onDropFiles?: (bot: Bot, files: FileList) => void;
}) {
  const onToggleScreen = useCallback(
    () => onToggleScreenByBot(bot.id),
    [bot.id, onToggleScreenByBot],
  );
  const onChangeChatHeight = useCallback(
    (height: number | undefined) => onChangeChatHeightByBot(bot.id, height),
    [bot.id, onChangeChatHeightByBot],
  );
  const onSwapBot = useCallback(
    (nextBotId: string) => onSwapBotAtSlot(slotIndex, nextBotId),
    [slotIndex, onSwapBotAtSlot],
  );
  const onRemoveTile = useCallback(() => onRemoveTileByBot(bot.id), [bot.id, onRemoveTileByBot]);
  const onDrop = useCallback(() => {
    if (droppableBotId) onSwapBotAtSlot(slotIndex, droppableBotId);
  }, [droppableBotId, onSwapBotAtSlot, slotIndex]);

  return (
    <div className={cn("relative flex min-h-0 min-w-0 flex-col", featured && "md:row-span-2")}>
      <MultiviewTile
        bot={bot}
        bots={bots}
        botsRef={botsRef}
        archivedBots={archivedBots}
        rpc={rpc}
        queries={queries}
        meId={meId}
        streamReplies={streamReplies}
        showToolActivity={showToolActivity}
        sandboxProvider={sandboxProvider}
        maximizedHere={maximizedHere}
        isMobile={isMobile}
        layout={layout}
        screenOnTop={screenOnTop}
        screenClosed={screenClosed}
        onToggleScreen={layout === "text" ? undefined : onToggleScreen}
        chatHeight={chatHeight}
        canRemove={canRemove}
        onChangeChatHeight={onChangeChatHeight}
        onSwapBot={onSwapBot}
        onRemoveTile={onRemoveTile}
        onMaximize={onMaximize}
        onOpenFullChat={onOpenFullChat}
        onOpenBot={onOpenBot}
        refreshBots={refreshBots}
        onBotUpdated={onBotUpdated}
        onUpgrade={onUpgrade}
        onSeen={onSeen}
        outOfSight={outOfSight}
        modelPicker={modelPicker}
        onDropFiles={onDropFiles}
      />
      {droppableBotId ? <MultiviewDropTarget onDrop={onDrop} /> : null}
    </div>
  );
});
