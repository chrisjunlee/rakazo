import { formatRunDuration } from "@rakazo/core";
import { cn } from "@rakazo/ui-web";
import type { ReactNode } from "react";

export function ChatBubble({
  speaker,
  children,
  className,
  quoteMessageId,
  otherAuthor,
  durationMs,
  edited,
}: {
  speaker: "user" | "bot";
  children: ReactNode;
  className?: string;
  quoteMessageId?: string;
  otherAuthor?: boolean;
  /** The run's wall clock, captioned faintly at the bubble's lower right once it finished. */
  durationMs?: number;
  /** Subtle caption shown at the lower end of an edited user bubble. */
  edited?: { label: string; title?: string };
}) {
  const duration = speaker === "bot" ? formatRunDuration(durationMs) : null;
  return (
    <div
      data-testid={speaker === "user" ? "message-user-bubble" : "message-bot-bubble"}
      data-quote-message-id={quoteMessageId}
      dir="auto"
      className={cn(
        "max-w-full rounded-2xl px-4 py-2.5 text-body-lg",
        speaker === "user" && "whitespace-pre-wrap wrap-anywhere",
        speaker === "bot"
          ? "bg-muted text-foreground"
          : otherAuthor
            ? "bg-muted text-foreground/90"
            : "bg-chat-user text-chat-user-foreground",
        className,
      )}
    >
      {children}
      {duration ? (
        <div
          data-testid="message-duration"
          className="mt-1 text-end text-label leading-4 text-muted-foreground/70"
        >
          {duration}
        </div>
      ) : null}
      {speaker === "user" && edited ? (
        <div
          data-testid="message-edited-indicator"
          title={edited.title}
          className={cn(
            "mt-1 text-end text-label leading-4",
            otherAuthor ? "text-muted-foreground/70" : "text-chat-user-foreground/75",
          )}
        >
          {edited.label}
        </div>
      ) : null}
    </div>
  );
}
