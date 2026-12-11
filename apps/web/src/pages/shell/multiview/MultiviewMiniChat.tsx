import { useLingui } from "@lingui/react/macro";
import type {
  Bot,
  ComputerReleaseReason,
  LoginFieldInput,
  MessageReaction,
  ThreadMessage,
} from "@rakazo/contracts";
import { chatUserBubbleColors } from "@rakazo/core";
import { Button, cn } from "@rakazo/ui-web";
import { ArrowUp, ChevronDown, ChevronUp, ExternalLink, Square } from "lucide-react";
import type { ReactNode, PointerEvent as ReactPointerEvent, RefObject } from "react";
import { memo, useMemo, useRef, useState } from "react";
import { Notice } from "../../../components/Notice";
import {
  composerDraftKey,
  readComposerDraft,
  writeComposerDraft,
} from "../../../lib/composer/composer-draft";
import type { createSpaceRpc } from "../../../lib/query/rpc";
import { Transcript } from "../chat/transcript";
import type { useTranscriptView } from "../chat/use-transcript-view";
import {
  MULTIVIEW_DEFAULT_CHAT_HEIGHT,
  MULTIVIEW_MAX_CHAT_HEIGHT,
  MULTIVIEW_MIN_CHAT_HEIGHT,
  snapChatHeight,
  wheelPixels,
} from "./multiview-state";

/** How far one arrow key press moves the divider. */
const KEY_STEP = 24;

const ignore = () => {};

/** A height that levels this divider with a neighbour's; `auto` when that neighbour sizes itself. */
type LevelHeight = { height: number; auto: boolean };

/** The chat heights that would level this divider with those of the tiles beside it. */
function levelChatHeights(divider: Element, height: number): LevelHeight[] {
  const tile = divider.closest(".mv-tile");
  if (!tile) return [];
  const own = tile.getBoundingClientRect();
  const { top } = divider.getBoundingClientRect();
  const others = divider.closest("main")?.querySelectorAll("[data-multiview-divider]") ?? [];
  return [...others].flatMap((other) => {
    const rect = other.closest(".mv-tile")?.getBoundingClientRect();
    const beside =
      rect &&
      (rect.right <= own.left || rect.left >= own.right) &&
      rect.top < own.bottom &&
      rect.bottom > own.top;
    if (!beside) return [];
    const level = height + top - other.getBoundingClientRect().top;
    if (level < MULTIVIEW_MIN_CHAT_HEIGHT || level > MULTIVIEW_MAX_CHAT_HEIGHT) return [];
    // Sizing itself only lands on the same line in a tile of the same size.
    const sameSize = Math.abs(rect.top - own.top) < 1 && Math.abs(rect.bottom - own.bottom) < 1;
    return [{ height: level, auto: sameSize && other.hasAttribute("data-multiview-auto") }];
  });
}

/**
 * A Multiview tile's chat. Under a screen it is a drawer with a divider that drags, scrolls or
 * takes arrow keys; with `fill` it is the tile's whole chat column.
 * Reuses `Transcript` so live streaming, tool steps, and inline cards stay identical.
 */
export const MultiviewMiniChat = memo(function MultiviewMiniChat({
  bot,
  rpc,
  meId,
  showToolActivity,
  view,
  running,
  loadingOlder,
  followRequest,
  scrollRef,
  fill = false,
  grow = false,
  chatHeight,
  automatic = false,
  drawerRef,
  onChangeChatHeight,
  onResizeChat,
  onMoveChat,
  onResetChat,
  sending,
  sendError,
  stopping,
  onSend,
  onStop,
  onLoadOlder,
  onAnswer,
  onReact,
  onRefresh,
  onBotChanged,
  onOpenBot,
  onOpenFullChat,
  onOpenComputer,
  onReleaseComputer,
  modelPicker,
}: {
  bot: Bot;
  rpc: ReturnType<typeof createSpaceRpc>;
  meId: string | undefined;
  showToolActivity: boolean;
  view: ReturnType<typeof useTranscriptView>;
  running: boolean;
  loadingOlder: boolean;
  followRequest: number;
  scrollRef: RefObject<HTMLDivElement | null>;
  fill?: boolean;
  /** Takes the tile's leftover height, divider kept, until a height is chosen by moving it. */
  grow?: boolean;
  chatHeight: number;
  /** No height was chosen, so the layout sizes the drawer. */
  automatic?: boolean;
  drawerRef: RefObject<HTMLDivElement | null>;
  onChangeChatHeight: (height: number) => void;
  /** Grows the drawer by this many pixels; negative shrinks it. */
  onResizeChat: (delta: number) => void;
  /** Sets the drawer to this height as its divider is dragged or stepped. */
  onMoveChat: (height: number) => void;
  /** Drops the chosen height, back to the layout's own sizing. */
  onResetChat: () => void;
  sending: boolean;
  sendError: string | null;
  stopping: boolean;
  onSend: (text: string, onSent: () => void) => void;
  onStop: () => void;
  onLoadOlder: () => Promise<void>;
  onAnswer: (
    message: ThreadMessage,
    text: string,
    fields?: LoginFieldInput[],
    dismiss?: boolean,
    remember?: false,
  ) => Promise<void>;
  onReact: (message: ThreadMessage, reaction: MessageReaction) => Promise<void>;
  onRefresh: () => Promise<void>;
  onBotChanged: () => Promise<void>;
  onOpenBot: (botId: string) => void;
  onOpenFullChat: () => void;
  onOpenComputer: (botId?: string, takeControl?: boolean) => void;
  onReleaseComputer: (
    botId: string,
    runId: string | undefined,
    reason: ComputerReleaseReason,
  ) => Promise<void>;
  /** The model and effort picker beside Send, when the chat setting shows it. */
  modelPicker: ReactNode;
}) {
  const { t } = useLingui();
  // The transcript is memoized: handing it the same functions every render keeps a keystroke or
  // a streamed token from re-rendering every message in the tile. They call the latest props.
  const latest = useRef({
    onLoadOlder,
    onOpenBot,
    onAnswer,
    onReact,
    onRefresh,
    onBotChanged,
    onOpenFullChat,
    onOpenComputer,
    onReleaseComputer,
  });
  latest.current = {
    onLoadOlder,
    onOpenBot,
    onAnswer,
    onReact,
    onRefresh,
    onBotChanged,
    onOpenFullChat,
    onOpenComputer,
    onReleaseComputer,
  };
  const handlers = useMemo(
    () => ({
      onLoadOlder: () => latest.current.onLoadOlder(),
      onOpenBot: (botId: string) => latest.current.onOpenBot(botId),
      onAnswer: (...args: Parameters<typeof onAnswer>) => latest.current.onAnswer(...args),
      onReact: (...args: Parameters<typeof onReact>) => latest.current.onReact(...args),
      onRefresh: () => latest.current.onRefresh(),
      onBotChanged: () => latest.current.onBotChanged(),
      openFullChat: () => latest.current.onOpenFullChat(),
      onOpenComputer: (...args: Parameters<typeof onOpenComputer>) =>
        latest.current.onOpenComputer(...args),
      onReleaseComputer: (...args: Parameters<typeof onReleaseComputer>) =>
        latest.current.onReleaseComputer(...args),
      onScrollRequestHandled: () => setScrollRequest(null),
      onJumpToMessage: (messageId: string) =>
        setScrollRequest((prev) => ({ messageId, nonce: (prev?.nonce ?? 0) + 1 })),
    }),
    [],
  );
  const userBubble = useMemo(() => chatUserBubbleColors(bot.color, bot.id), [bot.color, bot.id]);
  const draftKey = composerDraftKey({ botId: bot.id });
  const [draft, setDraft] = useState(() => readComposerDraft(draftKey));
  function editDraft(text: string) {
    setDraft(text);
    writeComposerDraft(draftKey, text);
  }
  const [scrollRequest, setScrollRequest] = useState<{
    messageId: string;
    nonce: number;
  } | null>(null);
  const lastOpenHeightRef = useRef(chatHeight > 0 ? chatHeight : MULTIVIEW_DEFAULT_CHAT_HEIGHT);
  if (chatHeight > 0) lastOpenHeightRef.current = chatHeight;

  /** Where a drag began: measured from there, so a snapped divider can be pulled free. */
  const dragRef = useRef<{
    y: number;
    height: number;
    targets: LevelHeight[];
    moved: boolean;
    /** Resting on the line of a neighbour that sizes itself. */
    auto: boolean;
  } | null>(null);
  // Set by the show and hide button, so only that animates.
  const [animate, setAnimate] = useState(false);

  const collapsed = !fill && chatHeight === 0;
  const trimmed = draft.trim();

  function submit() {
    if (!trimmed || sending) return;
    // Words typed while it sends are a new draft and stay.
    onSend(trimmed, () => setDraft((current) => (current.trim() === trimmed ? "" : current)));
  }

  function resize(delta: number) {
    setAnimate(false);
    onResizeChat(delta);
  }

  function shownHeight() {
    return drawerRef.current?.offsetHeight || chatHeight;
  }

  /** Moves the drawer; true when it clicked into line with a neighbour that sizes itself. */
  function moveChat(height: number, targets: readonly LevelHeight[]): boolean {
    setAnimate(false);
    const snapped = snapChatHeight(
      height,
      targets.map((target) => target.height),
    );
    onMoveChat(snapped);
    return targets.some((target) => target.auto && target.height === snapped);
  }

  function startDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (collapsed || (event.target as Element).closest("button")) return;
    event.preventDefault();
    // Captured, so the drag keeps following over the screen's frame.
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const height = shownHeight();
    const targets = levelChatHeights(event.currentTarget, height);
    dragRef.current = { y: event.clientY, height, targets, moved: false, auto: false };
  }

  function drag(event: ReactPointerEvent<HTMLDivElement>) {
    const start = dragRef.current;
    if (!start || (!start.moved && event.clientY === start.y)) return;
    start.moved = true;
    start.auto = moveChat(start.height + start.y - event.clientY, start.targets);
  }

  function endDrag() {
    const ended = dragRef.current;
    dragRef.current = null;
    if (!ended?.moved) return;
    // Sizing itself keeps it level when the window changes, which a fixed height would not.
    if (ended.auto) {
      onResetChat();
      return;
    }
    // A drag past what the tile can show keeps the height on screen.
    const shown = drawerRef.current?.offsetHeight;
    if (shown && shown < chatHeight) onMoveChat(shown);
  }

  function stepChat(divider: Element, delta: number) {
    if (collapsed) {
      resize(delta);
      return;
    }
    const height = shownHeight();
    const line = divider.closest("[data-multiview-divider]");
    if (moveChat(height + delta, line ? levelChatHeights(line, height) : [])) onResetChat();
  }

  return (
    <div
      className={cn(
        "flex min-h-0 flex-col bg-background/95",
        fill ? "flex-1" : "border-t border-border/70",
        grow && "flex-1",
      )}
    >
      {fill ? null : (
        // biome-ignore lint/a11y/noStaticElementInteractions: the separator inside takes the keys.
        <div
          data-testid={`multiview-divider-${bot.id}`}
          // Only an open chat's divider is a line for others to snap to.
          data-multiview-divider={collapsed ? undefined : ""}
          data-multiview-auto={automatic && !collapsed ? "" : undefined}
          onDoubleClick={(event) => {
            if (collapsed || (event.target as Element).closest("button")) return;
            setAnimate(false);
            onResetChat();
          }}
          onPointerDown={startDrag}
          onPointerMove={drag}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onWheel={(event) => resize(-wheelPixels(event))}
          className={cn(
            "group/divider flex shrink-0 touch-none items-center justify-between gap-2 px-2.5 py-1 text-caption text-muted-foreground select-none",
            !collapsed && "cursor-ns-resize",
          )}
        >
          <button
            type="button"
            onClick={() => {
              setAnimate(true);
              onChangeChatHeight(collapsed ? lastOpenHeightRef.current : 0);
            }}
            aria-expanded={!collapsed}
            aria-label={collapsed ? t`Show chat for ${bot.name}` : t`Hide chat for ${bot.name}`}
            className="inline-flex items-center gap-1 rounded-md px-1 py-0.5 text-caption font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            {collapsed ? (
              <ChevronUp size={13} strokeWidth={2} aria-hidden="true" />
            ) : (
              <ChevronDown size={13} strokeWidth={2} aria-hidden="true" />
            )}
            <span>{collapsed ? t`Show chat` : t`Chat`}</span>
            {running ? (
              <span className="ms-1 inline-block size-1.5 rounded-full bg-success" />
            ) : null}
          </button>
          {/* biome-ignore lint/a11y/useSemanticElements: a draggable divider is a custom separator. */}
          <div
            role="separator"
            tabIndex={0}
            aria-orientation="horizontal"
            aria-label={t`Resize chat for ${bot.name}`}
            aria-valuemin={MULTIVIEW_MIN_CHAT_HEIGHT}
            aria-valuemax={MULTIVIEW_MAX_CHAT_HEIGHT}
            aria-valuenow={chatHeight}
            title={t`Drag or scroll to resize. Double-click to reset`}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                onResetChat();
                return;
              }
              if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
              event.preventDefault();
              stepChat(event.currentTarget, event.key === "ArrowUp" ? KEY_STEP : -KEY_STEP);
            }}
            className="flex h-4 flex-1 items-center justify-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="h-1 w-12 rounded-full bg-border transition-colors group-hover/divider:bg-foreground/40" />
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t`Open full chat for ${bot.name}`}
            onClick={onOpenFullChat}
            className="text-muted-foreground"
          >
            <ExternalLink size={12} strokeWidth={1.9} aria-hidden="true" />
          </Button>
        </div>
      )}

      <div
        ref={drawerRef}
        data-animate={animate || undefined}
        className={cn(
          "mv-chat-drawer flex min-h-0 flex-col overflow-hidden",
          (fill || grow) && "flex-1",
        )}
        style={fill || grow ? undefined : { height: collapsed ? 0 : chatHeight }}
        aria-hidden={collapsed || undefined}
        inert={collapsed || undefined}
      >
        <div
          className={cn(
            "relative flex min-h-0 flex-1 flex-col [&_.rk-scroll]:px-2.5 [&_.rk-scroll]:pt-2 [&_.rk-scroll]:pb-2",
            fill ? "text-body" : "text-body-sm",
          )}
        >
          {(view.activeSnapshot?.messages.length ?? 0) === 0 && !running ? (
            <div className="grid flex-1 place-items-center px-3 text-center text-caption text-muted-foreground">
              <span>{t`Send a message to ${bot.name}`}</span>
            </div>
          ) : (
            <Transcript
              key={view.activeSnapshot?.threadId ?? bot.id}
              meId={meId}
              scrollRef={scrollRef}
              scrollRequest={scrollRequest}
              onScrollRequestHandled={handlers.onScrollRequestHandled}
              followRequest={followRequest}
              {...view.transcriptProps}
              showToolActivity={showToolActivity}
              unreadAfterSeq={null}
              loadingOlder={loadingOlder}
              userBubble={userBubble}
              speakingMessageId={null}
              onLoadOlder={handlers.onLoadOlder}
              onOpenBot={handlers.onOpenBot}
              onAnswer={handlers.onAnswer}
              onReply={handlers.openFullChat}
              onMarkUnread={ignore}
              onQuote={handlers.openFullChat}
              onReact={handlers.onReact}
              onJumpToMessage={handlers.onJumpToMessage}
              onOpenPeerMessages={handlers.openFullChat}
              onRefresh={handlers.onRefresh}
              onBotChanged={handlers.onBotChanged}
              onAddRoutine={handlers.openFullChat}
              voiceReady={false}
              callHoldsSpeaker={false}
              onSpeak={ignore}
              onOpenComputer={handlers.onOpenComputer}
              onReleaseComputer={handlers.onReleaseComputer}
              rpc={rpc}
            />
          )}
        </div>

        {sendError ? (
          <Notice tone="error" className="mx-2.5 mb-1">
            {sendError}
          </Notice>
        ) : null}

        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
          className="flex items-end gap-1.5 border-t border-border/50 px-2 py-1.5"
        >
          {modelPicker}
          <textarea
            rows={fill ? 2 : 1}
            value={draft}
            onChange={(event) => editDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void submit();
              }
            }}
            placeholder={t`Message ${bot.name}`}
            aria-label={t`Message ${bot.name}`}
            className={cn(
              "min-h-7 flex-1 resize-none rounded-lg bg-muted/60 px-2.5 py-1 text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring",
              fill ? "max-h-40 field-sizing-content text-body" : "max-h-20 text-body-sm",
            )}
          />
          {running && !trimmed ? (
            <Button
              type="button"
              variant="secondary"
              size="icon-xs"
              aria-label={t`Stop ${bot.name}`}
              disabled={stopping}
              onClick={onStop}
            >
              <Square size={11} className="fill-current" aria-hidden="true" />
            </Button>
          ) : (
            <Button
              type="submit"
              variant="default"
              size="icon-xs"
              aria-label={t`Send to ${bot.name}`}
              disabled={!trimmed || sending}
            >
              <ArrowUp size={13} strokeWidth={2.2} aria-hidden="true" />
            </Button>
          )}
        </form>
      </div>
    </div>
  );
});
