import { useEffect, useState } from "react";
import { desktopBridge } from "./platform/desktop";
import { useEventListener } from "./use-event-listener";

type DesktopServerWithVisibility = {
  onVisibility?: (listener: (visible: boolean) => void) => () => void;
  visibility?: (listener: (visible: boolean) => void) => () => void;
};

function readDocumentVisible(): boolean {
  if (typeof document === "undefined") return true;
  return document.visibilityState !== "hidden" && !document.hidden;
}

/**
 * Tracks whether the app window is currently visible to the user, combining standard
 * `document.visibilityState` with Electron's `desktop.server.visibility` bridge when available.
 */
export function usePageVisible(): boolean {
  const [docVisible, setDocVisible] = useState(readDocumentVisible);
  const [desktopVisible, setDesktopVisible] = useState(true);

  useEventListener(typeof document === "undefined" ? null : document, "visibilitychange", () => {
    setDocVisible(readDocumentVisible());
  });

  useEffect(() => {
    const server = desktopBridge()?.server as DesktopServerWithVisibility | undefined;
    const subscribe = server?.onVisibility ?? server?.visibility;
    if (typeof subscribe !== "function") return;
    return subscribe((visible) => {
      setDesktopVisible(Boolean(visible));
    });
  }, []);

  return docVisible && desktopVisible;
}
