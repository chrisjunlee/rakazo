import { useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";
import { desktopBridge } from "../lib/platform/desktop";
import { useEventListener } from "../lib/use-event-listener";
import type { MenuPosition } from "./TitleBarColorMenu";
import { TitleBarColorMenu } from "./TitleBarColorMenu";

type Overlay = EventTarget & {
  readonly visible: boolean;
};

/** The overlay only exists in an installed app whose manifest asks for window-controls-overlay. */
function controlsOverlay(nav: Navigator = navigator): Overlay | undefined {
  return (nav as Navigator & { windowControlsOverlay?: Overlay }).windowControlsOverlay;
}

function titleBarVisible(nav: Navigator = navigator): boolean {
  // The desktop shell brings its own chrome; the overlay belongs to an installed web app.
  return controlsOverlay(nav)?.visible === true && !desktopBridge();
}

/**
 * The installed app's own title bar, drawn in the strip the browser leaves to the page. Its color
 * is the persisted preference (`--title-bar-color`), right-click opens the color menu, and the
 * rest of the bar is a drag region like the desktop window's.
 */
export function TitleBar() {
  const { t } = useLingui();
  const [visible, setVisible] = useState(() => titleBarVisible());
  const [menu, setMenu] = useState<MenuPosition | null>(null);
  const [bar, setBar] = useState<HTMLDivElement | null>(null);
  const [overlay] = useState(() => controlsOverlay());

  useEventListener(overlay, "geometrychange", () => setVisible(titleBarVisible()));

  useEffect(() => {
    if (visible) document.documentElement.dataset.titleBar = "wco";
    else delete document.documentElement.dataset.titleBar;
  }, [visible]);

  // The drag region still delivers the right button, so the bar opens the color menu itself.
  useEventListener(visible ? bar : null, "contextmenu", (event) => {
    event.preventDefault();
    setMenu({ x: event.clientX, y: event.clientY });
  });

  if (!visible) return null;
  return (
    <>
      <div
        ref={setBar}
        data-testid="title-bar"
        className="rk-title-bar app-drag flex items-center border-b border-border px-3 text-caption font-medium text-muted-foreground"
      >
        {t`RockHyraxo`}
      </div>
      {menu ? <TitleBarColorMenu position={menu} onClose={() => setMenu(null)} /> : null}
    </>
  );
}
