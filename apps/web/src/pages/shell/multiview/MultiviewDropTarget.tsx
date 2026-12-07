import { cn } from "@rakazo/ui-web";
import { useState } from "react";
import { useEventListener } from "../../../lib/use-event-listener";

/** The bot whose sidebar row is being dragged right now, if any. */
export function useRosterDraggedBotId(): string | null {
  const [botId, setBotId] = useState<string | null>(null);
  useEventListener(window, "dragstart", (event) => {
    const row =
      event.target instanceof Element ? event.target.closest("[data-roster-bot-id]") : null;
    setBotId(row?.getAttribute("data-roster-bot-id") ?? null);
  });
  useEventListener(window, "dragend", () => setBotId(null));
  useEventListener(window, "drop", () => setBotId(null));
  return botId;
}

/**
 * Covers a tile while a bot is dragged, so a screen frame or text box under the pointer cannot
 * take the drag instead.
 */
export function MultiviewDropTarget({ onDrop }: { onDrop: () => void }) {
  const [over, setOver] = useState(false);
  return (
    // Pointer only: each tile's computer picker does the same from the keyboard.
    <div
      aria-hidden="true"
      data-multiview-drop={over ? "over" : "ready"}
      onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        event.preventDefault();
        onDrop();
      }}
      className={cn(
        "absolute inset-0 z-20 rounded-2xl border-2 border-dashed transition-colors",
        over ? "border-primary bg-primary/15" : "border-border",
      )}
    />
  );
}
