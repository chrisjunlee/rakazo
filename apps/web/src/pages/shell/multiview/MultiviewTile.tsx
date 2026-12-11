import { useLingui } from "@lingui/react/macro";
import { useTimeout } from "@rakazo/chat-ui/hooks";
import type { Bot, Me } from "@rakazo/contracts";
import { computerPreviewPlaceholder } from "@rakazo/i18n/computer-preview";
import { bestEffort } from "@rakazo/logging/best-effort";
import {
  BotAvatar,
  Button,
  cn,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Spinner,
} from "@rakazo/ui-web";
import {
  Camera,
  Check,
  ChevronDown,
  ExternalLink,
  Hand,
  Maximize2,
  Monitor,
  MonitorOff,
  MoreHorizontal,
  Paperclip,
  Power,
  PowerOff,
  RefreshCw,
  Trash2,
} from "lucide-react";
import type { RefObject } from "react";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { screenshotFileName } from "../../../components/computers/SaveScreenshotButton";
import { Notice } from "../../../components/Notice";
import { ScreenBackdrop } from "../../../components/screen-backdrop/ScreenBackdrop";
import { useExternalFileDrag } from "../../../lib/composer/use-external-file-drag";
import { runsOnUserMachine } from "../../../lib/computers/computer-sandbox";
import { screenFrames, screenIframeSandbox } from "../../../lib/computers/computer-screen";
import { decodeArtifactBase64, downloadArtifactBytes } from "../../../lib/pages/artifact-open";
import type { SpaceQueries } from "../../../lib/query/query";
import { useSave } from "../../../lib/query/query";
import type { createSpaceRpc } from "../../../lib/query/rpc";
import { useEventListener } from "../../../lib/use-event-listener";
import { usePageVisible } from "../../../lib/use-page-visible";
import { ComposerModelPicker } from "../composer/composer-model-picker";
import { DesktopKindEmptyState, resolveOwnedComputerScreen } from "../computers/computer-view";
import { MultiviewMiniChat } from "./MultiviewMiniChat";
import type { MultiviewLayout } from "./multiview-state";
import {
  clampMultiviewChatHeight,
  MULTIVIEW_DEFAULT_CHAT_HEIGHT,
  resizedChatHeight,
} from "./multiview-state";
import { useMultiviewTile } from "./use-multiview-tile";
import { useWatchedChat } from "./use-watched-chat";

const DATA_URL = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i;

/**
 * One live tile in Multiview: header with bot swap + control + full options menu,
 * live view-only/interactive computer screen, and collapsible mini chat below.
 */
const CHAT_HEIGHT_SETTLE_MS = 200;

export const MultiviewTile = memo(function MultiviewTile({
  bot,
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
  outOfSight = false,
  onSeen,
  isMobile,
  layout = "screens",
  screenOnTop = false,
  screenClosed = false,
  onToggleScreen,
  chatHeight,
  canRemove,
  onChangeChatHeight,
  onSwapBot,
  onRemoveTile,
  onMaximize,
  onOpenFullChat,
  onOpenBot,
  refreshBots,
  onBotUpdated,
  onUpgrade,
  modelPicker,
  onDropFiles,
}: {
  bot: Bot;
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
  /** Something covers the whole workspace, so nothing in this tile is being read. */
  outOfSight?: boolean;
  /** The tile's chat showed an unread reply. */
  onSeen: (botId: string) => void;
  isMobile: boolean;
  layout?: MultiviewLayout;
  /** In a column: the screen keeps its shape at the top and the chat takes the rest, until the
   * divider is moved. */
  screenOnTop?: boolean;
  screenClosed?: boolean;
  /** Absent where the layout shows no screens at all. */
  onToggleScreen?: () => void;
  chatHeight: number | undefined;
  canRemove: boolean;
  /** Undefined leaves the height to the layout again. */
  onChangeChatHeight: (height: number | undefined) => void;
  onSwapBot: (nextBotId: string) => void;
  onRemoveTile: () => void;
  onMaximize: (botId: string) => void;
  onOpenFullChat: (botId: string) => void;
  onOpenBot: (botId: string) => void;
  refreshBots: (includeArchived?: boolean) => Promise<void>;
  onBotUpdated: (updated: Bot) => void;
  onUpgrade: () => void;
  /** The model and effort picker for this tile; null when the chat picker setting is off. */
  modelPicker: { onConnect: () => void } | null;
  onDropFiles?: (bot: Bot, files: FileList) => void;
}) {
  const { t } = useLingui();
  const [tileElement, setTileElement] = useState<HTMLElement | null>(null);
  const enteredNodes = useRef(new Set<Node>());
  const [fileDropOver, setFileDropOver] = useState(false);
  const resetFileDrop = () => {
    enteredNodes.current.clear();
    setFileDropOver(false);
  };
  const { isExternalFileDrag } = useExternalFileDrag(resetFileDrop);
  const acceptsFileDrop = (dataTransfer: DataTransfer | null) =>
    Boolean(onDropFiles) && isExternalFileDrag(dataTransfer);
  useEventListener(tileElement, "dragenter", (event) => {
    if (!acceptsFileDrop(event.dataTransfer) || !(event.target instanceof Node)) return;
    event.preventDefault();
    enteredNodes.current.add(event.target);
    setFileDropOver(true);
  });
  useEventListener(tileElement, "dragover", (event) => {
    if (!acceptsFileDrop(event.dataTransfer)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  });
  useEventListener(tileElement, "dragleave", (event) => {
    if (!acceptsFileDrop(event.dataTransfer)) return;
    const targets = enteredNodes.current;
    if (event.target instanceof Node) targets.delete(event.target);
    for (const target of targets) if (!target.isConnected) targets.delete(target);
    if (targets.size === 0) setFileDropOver(false);
  });
  useEventListener(tileElement, "drop", (event) => {
    if (!acceptsFileDrop(event.dataTransfer)) return;
    event.preventDefault();
    resetFileDrop();
    if (event.dataTransfer && event.dataTransfer.files.length > 0) {
      onDropFiles?.(bot, event.dataTransfer.files);
    }
  });
  const pageVisible = usePageVisible();
  const screenPaused = !pageVisible || outOfSight;
  /** Chat column with the computer as a small window at its top end. */
  const chats = layout === "chats";
  const closed = layout === "text" || screenClosed;
  /** Without a large screen above it, the chat takes the whole tile. */
  const fillChat = layout !== "screens" || closed;
  const screenActive = !closed && !screenPaused && !maximizedHere;

  // What this tile's own actions report; the chat composer that shows it elsewhere is hidden here.
  const [tileError, setTileError] = useState<string | null>(null);
  const tile = useMultiviewTile({
    bot,
    bots,
    botsRef,
    archivedBots,
    rpc,
    queries,
    meId,
    streamReplies,
    sandboxProvider,
    screenActive,
    refreshBots,
    onUpgrade,
    onSendError: setTileError,
  });

  const [swapOpen, setSwapOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [confirmTakeover, setConfirmTakeover] = useState(false);
  const [taking, setTaking] = useState(false);
  const drawerRef = useRef<HTMLDivElement>(null);
  const screenIframeRef = useRef<HTMLIFrameElement | null>(null);
  const attachScreenFrame = useCallback(
    (frame: HTMLIFrameElement | null) => {
      screenIframeRef.current = frame;
      tile.computerState.setScreenFrame(frame);
    },
    [tile.computerState.setScreenFrame],
  );

  const owned = resolveOwnedComputerScreen(
    bot.id,
    tile.computer,
    tile.computerControls.embeddedScreenUrl,
    tile.computerState.screenBotId ?? null,
    tile.computerState.heldScreen,
  );
  const computer = owned.computer;
  const embeddedScreenUrl = owned.embeddedScreenUrl;
  const heldScreen = owned.heldScreen;
  const booting = tile.computerState.booting;
  const running = computer?.state === "running";
  const showing =
    !maximizedHere &&
    !screenPaused &&
    running &&
    Boolean(embeddedScreenUrl) &&
    !tile.computerControls.computerScreenError;
  const controlling = Boolean(tile.computerControls.hasControl && showing);
  const asleep =
    !maximizedHere &&
    !showing &&
    !booting &&
    !tile.computerControls.computerBooting &&
    !tile.computerControls.computerScreenError &&
    !runsOnUserMachine(computer) &&
    (!computer || computer.state === "stopped" || computer.state === "suspended");

  useEffect(() => {
    setConfirmTakeover(false);
  }, [bot.id, showing, controlling]);

  const screenshot = useSave({
    save: async (_input: undefined, client) => {
      const { image } = await client.computer.preview({ botId: bot.id });
      const match = image ? DATA_URL.exec(image) : null;
      if (!match?.[1] || !match[2]) throw new Error("The computer returned no screen image");
      return { mimeType: match[1], bytes: decodeArtifactBase64(match[2]) };
    },
    onSaved: ({ mimeType, bytes }) =>
      downloadArtifactBytes(screenshotFileName(mimeType, new Date()), mimeType, bytes),
  });

  async function takeControl() {
    if (taking) return;
    setConfirmTakeover(false);
    setTaking(true);
    try {
      await tile.computerControls.takeDockedControl();
    } finally {
      setTaking(false);
    }
  }

  function requestControl() {
    if (!showing || controlling || taking) return;
    if (computer?.controlHolder === "bot") {
      setConfirmTakeover(true);
      return;
    }
    void takeControl();
  }

  const defaultChatHeight = isMobile ? 124 : MULTIVIEW_DEFAULT_CHAT_HEIGHT;
  // A drag or a scroll on the divider moves only this tile; the layout everyone shares (and
  // storage) takes the height once it stops, instead of re-rendering the whole shell per event.
  const [movingHeight, setMovingHeight] = useState<number | null>(null);
  useTimeout(
    () => {
      if (movingHeight === null) return;
      onChangeChatHeight(movingHeight);
      setMovingHeight(null);
    },
    movingHeight === null ? null : CHAT_HEIGHT_SETTLE_MS,
    movingHeight,
  );
  const effectiveChatHeight = movingHeight ?? chatHeight ?? defaultChatHeight;
  // A tall, narrow tile would letterbox its screen; until a height is chosen the chat grows.
  const chatGrows = screenOnTop && !fillChat && chatHeight === undefined && movingHeight === null;
  function resizeChat(delta: number) {
    const height =
      effectiveChatHeight === 0 ? 0 : drawerRef.current?.offsetHeight || effectiveChatHeight;
    const next = resizedChatHeight(height, delta);
    if (next !== effectiveChatHeight) setMovingHeight(next);
  }
  function moveChat(height: number) {
    const next = clampMultiviewChatHeight(height);
    if (chatGrows || next !== effectiveChatHeight) setMovingHeight(next);
  }
  function resetChat() {
    setMovingHeight(null);
    onChangeChatHeight(undefined);
  }
  useWatchedChat({
    botId: bot.id,
    unread: bot.unread,
    watched: !outOfSight && (fillChat || effectiveChatHeight > 0),
    onSeen,
  });
  const liveBots = bots.filter((candidate) => !candidate.archivedAt);

  return (
    <section
      ref={setTileElement}
      data-testid={`multiview-tile-${bot.id}`}
      className={cn(
        "mv-tile relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border bg-card/70 shadow-sm",
        controlling
          ? "mv-tile-controlled border-success/60"
          : "border-border/80 hover:border-border",
      )}
    >
      {fileDropOver ? (
        <div
          aria-hidden="true"
          data-testid="multiview-file-drop-overlay"
          className="pointer-events-none! absolute inset-1.5 z-40 grid place-items-center rounded-xl border-2 border-dashed border-ring bg-background/80"
        >
          <span className="grid size-10 place-items-center rounded-full bg-muted text-muted-foreground">
            <Paperclip size={18} strokeWidth={1.8} />
          </span>
        </div>
      ) : null}
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-background/60 px-2.5 py-1.5">
        <Popover open={swapOpen} onOpenChange={setSwapOpen}>
          <PopoverTrigger
            render={
              <button
                type="button"
                aria-label={t`Select computer (${bot.name})`}
                className="flex min-w-0 items-center gap-2 rounded-lg px-1.5 py-1 text-start transition-colors hover:bg-muted/70"
              />
            }
          >
            <BotAvatar
              avatarSet={bot.avatarSet}
              color={bot.color}
              identity={bot.id}
              size={22}
              status={bot.status}
            />
            <span className="truncate text-body-sm font-medium text-foreground" dir="auto">
              {bot.name}
            </span>
            <span
              aria-hidden="true"
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                controlling
                  ? "bg-success"
                  : running
                    ? "bg-success/80"
                    : booting
                      ? "bg-warning"
                      : "bg-muted-foreground/40",
              )}
            />
            <ChevronDown size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          </PopoverTrigger>
          <PopoverContent align="start" className="w-56 gap-0 p-1.5">
            {/* off-scale: menu section heading in a tile. */}
            <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
              {t`Choose computer`}
            </div>
            <div className="max-h-64 overflow-y-auto">
              {liveBots.map((candidate) => {
                const selected = candidate.id === bot.id;
                return (
                  <button
                    key={candidate.id}
                    type="button"
                    onClick={() => {
                      setSwapOpen(false);
                      if (!selected) onSwapBot(candidate.id);
                    }}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-start text-body-sm transition-colors",
                      selected ? "bg-muted font-medium text-foreground" : "hover:bg-muted/60",
                    )}
                  >
                    <BotAvatar
                      avatarSet={candidate.avatarSet}
                      color={candidate.color}
                      identity={candidate.id}
                      size={20}
                      status={candidate.status}
                    />
                    <span className="min-w-0 flex-1 truncate" dir="auto">
                      {candidate.name}
                    </span>
                    {candidate.computerMode === "dedicated" ? (
                      // off-scale: badge in a tile menu.
                      <span className="text-[10px] text-muted-foreground">{t`Dedicated`}</span>
                    ) : null}
                    {selected ? <Check size={14} className="shrink-0 text-success" /> : null}
                  </button>
                );
              })}
            </div>
          </PopoverContent>
        </Popover>

        <div className="flex shrink-0 items-center gap-1">
          {controlling ? (
            <Button
              type="button"
              variant="secondary"
              size="xs"
              onClick={() => void tile.computerControls.releaseComputer()}
              className="text-success"
            >
              <Hand size={12} aria-hidden="true" />
              <span>{t`Hand back`}</span>
            </Button>
          ) : showing && !chats && !closed ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={taking}
              onClick={requestControl}
            >
              <span>{t`Control`}</span>
            </Button>
          ) : null}

          {onToggleScreen ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={closed ? t`Show screen of ${bot.name}` : t`Close screen of ${bot.name}`}
              title={closed ? t`Show screen` : t`Close screen`}
              onClick={onToggleScreen}
              className="text-muted-foreground"
            >
              {closed ? (
                <Monitor size={13} strokeWidth={1.85} aria-hidden="true" />
              ) : (
                <MonitorOff size={13} strokeWidth={1.85} aria-hidden="true" />
              )}
            </Button>
          ) : null}

          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t`Maximize ${bot.name}`}
            onClick={() => onMaximize(bot.id)}
            className="text-muted-foreground"
          >
            <Maximize2 size={13} strokeWidth={1.85} aria-hidden="true" />
          </Button>

          <Popover open={moreOpen} onOpenChange={setMoreOpen}>
            <PopoverTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t`More options for ${bot.name}`}
                  className="text-muted-foreground"
                />
              }
            >
              <MoreHorizontal size={14} strokeWidth={1.9} aria-hidden="true" />
            </PopoverTrigger>
            <PopoverContent align="end" className="w-60 gap-1 p-1.5">
              {!runsOnUserMachine(computer) ? (
                running ? (
                  <MenuRow
                    icon={<PowerOff size={14} aria-hidden="true" />}
                    label={tile.powerOff.pending ? t`Turning off…` : t`Turn off computer`}
                    danger
                    disabled={tile.powerOff.pending}
                    onClick={() => {
                      tile.powerOff.run(undefined);
                      setMoreOpen(false);
                    }}
                  />
                ) : (
                  <MenuRow
                    icon={<Power size={14} aria-hidden="true" />}
                    label={t`Wake computer`}
                    disabled={booting}
                    onClick={() => {
                      tile.wakeComputer();
                      setMoreOpen(false);
                    }}
                  />
                )
              ) : null}

              {running ? (
                <MenuRow
                  icon={<RefreshCw size={14} aria-hidden="true" />}
                  label={t`Refresh screen`}
                  onClick={() => {
                    bestEffort(
                      "multiview.refreshScreen",
                      tile.computerControls.refreshDockedComputer(),
                    );
                    setMoreOpen(false);
                  }}
                />
              ) : null}

              {running && !runsOnUserMachine(computer) ? (
                <MenuRow
                  icon={<Camera size={14} aria-hidden="true" />}
                  label={screenshot.pending ? t`Saving screenshot…` : t`Save screenshot`}
                  disabled={screenshot.pending}
                  onClick={() => {
                    screenshot.run(undefined);
                    setMoreOpen(false);
                  }}
                />
              ) : null}

              <MenuRow
                icon={<Maximize2 size={14} aria-hidden="true" />}
                label={t`Open full screen`}
                onClick={() => {
                  setMoreOpen(false);
                  onMaximize(bot.id);
                }}
              />

              <MenuRow
                icon={<ExternalLink size={14} aria-hidden="true" />}
                label={t`Open full chat`}
                onClick={() => {
                  setMoreOpen(false);
                  onOpenFullChat(bot.id);
                }}
              />

              <div className="border-t border-border/60 pt-1">
                {fillChat ? null : (
                  <MenuRow
                    icon={
                      effectiveChatHeight === 0 ? (
                        <ChevronDown size={14} aria-hidden="true" />
                      ) : (
                        <ChevronDown size={14} className="rotate-180" aria-hidden="true" />
                      )
                    }
                    label={effectiveChatHeight === 0 ? t`Show mini chat` : t`Hide mini chat`}
                    onClick={() => {
                      onChangeChatHeight(
                        effectiveChatHeight === 0 ? MULTIVIEW_DEFAULT_CHAT_HEIGHT : 0,
                      );
                      setMoreOpen(false);
                    }}
                  />
                )}
                {canRemove ? (
                  <MenuRow
                    icon={<Trash2 size={14} aria-hidden="true" />}
                    label={t`Remove from Multiview`}
                    danger
                    onClick={() => {
                      setMoreOpen(false);
                      onRemoveTile();
                    }}
                  />
                ) : null}
              </div>
            </PopoverContent>
          </Popover>
        </div>
      </header>

      {/* The same elements with a large or a small screen, so switching never reloads its frame.
          A closed screen is removed, so nothing streams to a tile read as text. */}
      {closed ? null : (
        <div className={chats ? "relative z-10 h-0 shrink-0" : "contents"}>
          <div
            data-testid={`multiview-screen-${bot.id}`}
            className={cn(
              "flex items-center justify-center overflow-hidden",
              chats
                ? "absolute end-2 top-2 aspect-[16/10] w-2/5 max-w-72 min-w-36 rounded-lg border border-border bg-muted shadow-md"
                : chatGrows
                  ? "relative aspect-[16/10] max-h-[70%] w-full shrink-0 bg-muted/50"
                  : "relative min-h-24 flex-1 bg-muted/50",
            )}
          >
            {maximizedHere ? (
              <div className="grid h-full place-items-center px-4 text-center text-body-sm text-muted-foreground">
                <span>{t`Open in full window`}</span>
              </div>
            ) : screenPaused ? (
              <div
                data-testid={`multiview-screen-paused-${bot.id}`}
                className="grid h-full place-items-center px-4 text-center text-body-sm text-muted-foreground"
              >
                <span>Screen paused while hidden</span>
              </div>
            ) : runsOnUserMachine(computer) ? (
              <DesktopKindEmptyState className="grid h-full place-items-center px-4 text-center text-body-sm text-muted-foreground" />
            ) : showing && embeddedScreenUrl ? (
              <>
                <ScreenBackdrop
                  botColor={bot.color}
                  computer={computer}
                  working={tile.running}
                  frameRef={screenIframeRef}
                />
                {screenFrames(tile.computerState.screenFrameKey, embeddedScreenUrl, heldScreen).map(
                  (frame) => (
                    <iframe
                      key={frame.key}
                      title={frame.held ? undefined : t`${bot.name} screen`}
                      aria-hidden={frame.held || undefined}
                      tabIndex={controlling && !frame.held ? 0 : -1}
                      ref={frame.held ? undefined : attachScreenFrame}
                      src={frame.url}
                      sandbox={screenIframeSandbox(frame.url)}
                      allow="clipboard-read; clipboard-write"
                      style={{ pointerEvents: controlling && !frame.held ? "auto" : "none" }}
                      className={cn(
                        "h-full w-full border-0 [color-scheme:normal]",
                        frame.held
                          ? "absolute inset-0 z-[2] bg-black"
                          : "relative z-[1] bg-transparent",
                      )}
                    />
                  ),
                )}
                {chats && !controlling ? (
                  <button
                    type="button"
                    aria-label={t`Full screen ${bot.name}`}
                    title={t`Full screen`}
                    onClick={() => onMaximize(bot.id)}
                    className="absolute inset-0 rounded-lg outline-none hover:ring-2 hover:ring-foreground/25 hover:ring-inset focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  />
                ) : !controlling ? (
                  confirmTakeover ? (
                    <div className="absolute inset-0 flex items-center justify-center bg-black/40 p-2">
                      <div className="flex max-w-64 flex-col items-center gap-2.5 rounded-xl bg-black/85 px-4 py-3 text-center text-body-sm text-white ring-1 ring-white/15 backdrop-blur-sm">
                        <span>{t`${bot.name} is using the computer.`}</span>
                        <div className="flex items-center gap-2">
                          <Button
                            type="button"
                            variant="secondary"
                            size="xs"
                            onClick={() => setConfirmTakeover(false)}
                          >
                            {t`Cancel`}
                          </Button>
                          <Button
                            type="button"
                            variant="default"
                            size="xs"
                            disabled={taking}
                            onClick={() => void takeControl()}
                          >
                            {t`Take control`}
                          </Button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      aria-label={t`Double-click to take control of ${bot.name}`}
                      onDoubleClick={requestControl}
                      className="group absolute inset-0 flex items-end justify-end p-2 focus:outline-none"
                    >
                      {/* off-scale: overlay caption on a computer tile. */}
                      <span className="pointer-events-none rounded-full bg-black/60 px-2 py-0.5 text-[10px] font-medium text-white/75 opacity-0 ring-1 ring-white/15 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                        {t`Double-click to control`}
                      </span>
                    </button>
                  )
                ) : null}
              </>
            ) : asleep && chats ? (
              <div className="flex flex-col items-center gap-1 px-2 text-center">
                <span className="text-caption text-muted-foreground">{t`Asleep`}</span>
                <Button type="button" variant="secondary" size="xs" onClick={tile.wakeComputer}>
                  {t`Wake`}
                </Button>
              </div>
            ) : asleep ? (
              <div className="flex flex-col items-center gap-1.5 px-4 py-3 text-center">
                <span aria-hidden="true" className="relative">
                  <BotAvatar
                    avatarSet={bot.avatarSet}
                    color={bot.color}
                    identity={bot.id}
                    size={32}
                    className="opacity-50 grayscale"
                  />
                  <span className="absolute -end-3 -top-1 text-caption font-medium leading-none text-muted-foreground/70">
                    z<sup>z</sup>
                  </span>
                </span>
                <span className="text-body-sm text-muted-foreground">{t`Asleep`}</span>
                <Button type="button" variant="secondary" size="xs" onClick={tile.wakeComputer}>
                  {t`Wake`}
                </Button>
              </div>
            ) : (
              <div
                className={cn(
                  "grid h-full place-items-center text-center text-muted-foreground",
                  chats ? "overflow-auto px-2 text-caption" : "px-4 text-body-sm",
                )}
              >
                {tile.computerControls.computerScreenError ??
                  tile.computerControls.computerBooting ?? (
                    <div className="flex flex-col items-center gap-2">
                      {booting || computer?.state === "booting" ? (
                        <Spinner aria-label={t`Connecting…`} />
                      ) : null}
                      <span>{computerPreviewPlaceholder(computer?.state, booting)}</span>
                    </div>
                  )}
              </div>
            )}
          </div>
        </div>
      )}

      {tile.powerOff.error ? (
        <Notice tone="error" className="rounded-none border-x-0 px-2.5 py-1 text-caption">
          {tile.powerOff.error.message}
        </Notice>
      ) : screenshot.error ? (
        <Notice tone="error" className="rounded-none border-x-0 px-2.5 py-1 text-caption">
          {t`Could not save screenshot`}
        </Notice>
      ) : tileError ? (
        <Notice tone="error" className="rounded-none border-x-0 px-2.5 py-1 text-caption">
          {tileError}
        </Notice>
      ) : null}

      <MultiviewMiniChat
        bot={bot}
        rpc={rpc}
        meId={meId}
        showToolActivity={showToolActivity}
        view={tile.view}
        running={tile.running}
        loadingOlder={tile.loadingOlder}
        followRequest={tile.followRequest}
        scrollRef={tile.thread.messageScroll}
        fill={fillChat}
        grow={chatGrows}
        chatHeight={effectiveChatHeight}
        automatic={chatHeight === undefined && movingHeight === null}
        drawerRef={drawerRef}
        onChangeChatHeight={onChangeChatHeight}
        onResizeChat={resizeChat}
        onMoveChat={moveChat}
        onResetChat={resetChat}
        sending={tile.send.pending}
        sendError={tile.send.error?.message ?? null}
        stopping={tile.stop.pending}
        onSend={(text, onSent) => {
          setTileError(null);
          tile.send.run({ text, onSent });
        }}
        onStop={() => tile.stop.run(undefined)}
        onLoadOlder={tile.loadOlder}
        onAnswer={tile.answerMessage}
        onReact={tile.reactToMessage}
        onRefresh={tile.refreshThread}
        onBotChanged={() => refreshBots()}
        onOpenBot={onOpenBot}
        onOpenFullChat={() => onOpenFullChat(bot.id)}
        onOpenComputer={tile.computerControls.onOpenComputer}
        onReleaseComputer={tile.computerControls.onReleaseComputer}
        modelPicker={
          modelPicker ? (
            <ComposerModelPicker
              bot={bot}
              onSaved={onBotUpdated}
              onConnect={modelPicker.onConnect}
            />
          ) : null
        }
      />
    </section>
  );
});

function MenuRow({
  icon,
  label,
  danger = false,
  disabled = false,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  danger?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-start text-body-sm transition-colors disabled:opacity-45",
        danger ? "text-destructive hover:bg-destructive/10" : "text-foreground hover:bg-muted",
      )}
    >
      <span className={cn("shrink-0", !danger && "text-muted-foreground")}>{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </button>
  );
}
