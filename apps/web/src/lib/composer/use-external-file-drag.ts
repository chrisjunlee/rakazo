import { useCallback, useRef } from "react";
import { useEventListener } from "../use-event-listener";
import { isFileDrag } from "./pending-attachments";

/**
 * Distinguishes files dragged in from outside the page from images or links dragged within it.
 * A drag source removed from the DOM mid-drag stops counting as an in-page drag.
 */
export function useExternalFileDrag(onDragEnd?: () => void) {
  const pageDragSource = useRef<Node | null>(null);
  const onDragEndRef = useRef(onDragEnd);
  onDragEndRef.current = onDragEnd;

  useEventListener(window, "dragstart", (event) => {
    pageDragSource.current = event.target instanceof Node ? event.target : null;
  });

  const endDrag = () => {
    pageDragSource.current = null;
    onDragEndRef.current?.();
  };

  useEventListener(window, "dragend", endDrag);
  useEventListener(window, "drop", endDrag);

  const isExternalFileDrag = useCallback(
    (dataTransfer: Pick<DataTransfer, "types" | "items"> | null) =>
      !pageDragSource.current?.isConnected && isFileDrag(dataTransfer),
    [],
  );

  return { isExternalFileDrag };
}
