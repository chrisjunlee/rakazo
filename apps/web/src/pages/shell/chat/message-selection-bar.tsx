import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ThreadMessage } from "@rakazo/contracts";
import { Button } from "@rakazo/ui-web";
import { Check, Reply, Trash2, X } from "lucide-react";
import type { HTMLAttributes, ReactNode } from "react";

/** Bubbles stop at a readable line length instead of stretching with wide windows. */
export function bubbleFrameWidth(role: ThreadMessage["role"]) {
  return role === "user"
    ? "max-w-[min(84%,calc(100%_-_8rem),39rem)] [@media(hover:none)]:max-w-[min(84%,39rem)]"
    : "max-w-[min(88%,calc(100%_-_8rem),39rem)] [@media(hover:none)]:max-w-[min(88%,39rem)]";
}

function messageBubbleFrameClass(
  message: ThreadMessage,
  hasPages: boolean,
  editing: boolean,
): string {
  if (
    message.blocks.some(
      (block) =>
        block.kind === "ask" || block.kind === "mcp_approval" || block.kind === "tool_question",
    )
  ) {
    return "relative w-full min-w-0 max-w-[min(calc(100%_-_8rem),36rem)] [@media(hover:none)]:max-w-xl";
  }
  // Product cards scroll across the transcript, wider than a bubble, but
  // still leave room for the actions beside them.
  if (message.blocks.some((block) => block.kind === "products")) {
    return "relative w-full min-w-0 max-w-[calc(100%_-_8rem)] [@media(hover:none)]:max-w-none";
  }
  const fullWidth =
    editing ||
    message.blocks.some(
      (block) =>
        block.kind === "app_connect" ||
        block.kind === "page" ||
        block.kind === "computer" ||
        block.kind === "phone_call" ||
        block.kind === "routine_event",
    ) ||
    hasPages;
  return `relative ${fullWidth ? "w-full" : "w-fit"} min-w-0 ${bubbleFrameWidth(message.role)}`;
}

/** Row container with optional multi-select checkbox overlay and swipe-to-reply cue. */
export function TranscriptMessageFrame({
  message,
  peerReceipt,
  hasPages,
  editing = false,
  selecting,
  deletable,
  selected,
  onToggle,
  swipe,
  children,
  footer,
}: {
  message: ThreadMessage;
  peerReceipt: boolean;
  hasPages: boolean;
  editing?: boolean;
  selecting: boolean;
  deletable: boolean;
  selected: boolean;
  onToggle?: () => void;
  swipe?: HTMLAttributes<HTMLDivElement>;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const { t } = useLingui();
  const selectableRow = selecting && deletable;
  const selectRowClass = selectableRow
    ? `rounded-xl px-2 py-1 transition-colors ${selected ? "bg-accent/60" : "hover:bg-accent/30"}`
    : "";
  return (
    <div
      data-message-id={message.id}
      data-selected={selected || undefined}
      className={peerReceipt ? "relative" : `group/message relative hover:z-[1] ${selectRowClass}`}
    >
      <div
        className={
          peerReceipt
            ? undefined
            : `relative flex ${selectableRow ? "items-start gap-2 ps-7" : ""} ${message.role === "user" ? "justify-end" : "justify-start"}`
        }
      >
        {selectableRow && onToggle ? (
          <button
            type="button"
            aria-pressed={selected}
            aria-label={selected ? t`Deselect message` : t`Select message`}
            onClick={onToggle}
            className="absolute inset-0 z-10 flex cursor-pointer items-start rounded-xl text-start focus-visible:outline-2 focus-visible:outline-ring"
          >
            <span
              aria-hidden="true"
              className={`ms-1 mt-2 grid size-5 shrink-0 place-items-center rounded-full border transition-colors ${
                selected
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-muted-foreground/50 bg-background"
              }`}
            >
              {selected ? <Check size={12} strokeWidth={2.5} /> : null}
            </span>
          </button>
        ) : null}
        <div
          {...swipe}
          data-testid={peerReceipt ? undefined : "message-bubble-frame"}
          className={peerReceipt ? undefined : messageBubbleFrameClass(message, hasPages, editing)}
        >
          {swipe ? (
            <Reply
              aria-hidden
              size={18}
              className="pointer-events-none absolute -left-8 top-2.5 hidden text-muted-foreground [[data-reply-ready]>&]:block"
            />
          ) : null}
          {children}
        </div>
      </div>
      {footer}
    </div>
  );
}

/** Replaces the composer while chat messages are selected for bulk deletion. */
export function MessageSelectionBar({
  count,
  busy = false,
  onCancel,
  onDelete,
}: {
  count: number;
  busy?: boolean;
  onCancel: () => void;
  onDelete: () => void;
}) {
  const { t } = useLingui();
  return (
    <div
      data-testid="message-selection-bar"
      className="mx-auto w-full max-w-[44rem] px-3 pb-3 pt-1 sm:px-5"
    >
      <div className="flex items-center justify-between gap-3 rounded-2xl border border-border/80 bg-card/95 px-3 py-2 shadow-sm backdrop-blur-sm">
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onCancel}>
          <X size={15} strokeWidth={1.7} />
          <Trans>Cancel</Trans>
        </Button>
        <span className="text-body-sm font-medium text-muted-foreground">
          {t`${plural(count, { one: "# message selected", other: "# messages selected" })}`}
        </span>
        <Button
          type="button"
          variant="destructive"
          size="sm"
          disabled={count === 0 || busy}
          onClick={onDelete}
        >
          <Trash2 size={15} strokeWidth={1.7} />
          <Trans>Delete</Trans>
        </Button>
      </div>
    </div>
  );
}
