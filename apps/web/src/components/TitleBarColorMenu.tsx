import { useLingui } from "@lingui/react/macro";
import { useRef, useState } from "react";
import {
  normalizeTitleBarColor,
  TITLE_BAR_COLOR_PRESETS,
  titleBarColorPreference,
} from "../lib/preferences/title-bar-color";
import { useEventListener } from "../lib/use-event-listener";

export type MenuPosition = { x: number; y: number };

const MENU_WIDTH_PX = 216;
const VIEWPORT_MARGIN_PX = 8;

/** Keeps the menu on screen when the click lands near an edge. */
export function menuPosition(position: MenuPosition, viewport: { width: number; height: number }) {
  return {
    x: Math.max(
      VIEWPORT_MARGIN_PX,
      Math.min(position.x, viewport.width - MENU_WIDTH_PX - VIEWPORT_MARGIN_PX),
    ),
    y: Math.max(VIEWPORT_MARGIN_PX, Math.min(position.y, viewport.height - MENU_WIDTH_PX)),
  };
}

/** Right-click menu on the window title bar: presets, a hex field, and "follow the theme". */
export function TitleBarColorMenu({
  position,
  onClose,
}: {
  position: MenuPosition;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const selected = titleBarColorPreference.use();
  const [hex, setHex] = useState(selected ?? "");
  const menuRef = useRef<HTMLDivElement>(null);

  useEventListener(document, "pointerdown", (event) => {
    if (menuRef.current?.contains(event.target as Node)) return;
    onClose();
  });
  useEventListener(document, "keydown", (event) => {
    if (event.key === "Escape") onClose();
  });

  if (typeof window === "undefined") return null;
  const at = menuPosition(position, { width: window.innerWidth, height: window.innerHeight });
  const draft = normalizeTitleBarColor(hex);
  const choose = (color: string | null) => {
    titleBarColorPreference.set(color);
    onClose();
  };

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={t`Title bar color`}
      data-testid="title-bar-color-menu"
      className="app-no-drag fixed z-50 w-[216px] rounded-lg bg-popover p-2 text-popover-foreground shadow-md ring-1 ring-foreground/10"
      style={{ left: at.x, top: at.y }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="grid grid-cols-4 gap-1.5">
        {TITLE_BAR_COLOR_PRESETS.map((preset) => (
          <button
            key={preset.value}
            type="button"
            role="menuitemradio"
            aria-checked={selected === preset.value}
            aria-label={preset.name}
            title={preset.name}
            className="size-9 rounded-md ring-1 ring-foreground/15 ring-offset-1 ring-offset-popover aria-checked:ring-2 aria-checked:ring-foreground/60"
            style={{ background: preset.value }}
            onClick={() => choose(preset.value)}
          />
        ))}
      </div>
      <form
        className="mt-2 flex items-center gap-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          if (draft) choose(draft);
        }}
      >
        <input
          aria-label={t`Custom color`}
          placeholder={t`#rrggbb`}
          spellCheck={false}
          value={hex}
          onChange={(event) => setHex(event.target.value)}
          className="h-8 min-w-0 flex-1 rounded-md border border-border bg-background px-2 font-mono text-caption text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        <button
          type="submit"
          disabled={draft === null}
          className="h-8 rounded-md border border-border px-2 text-caption font-medium text-foreground disabled:opacity-40"
        >
          {t`Apply`}
        </button>
      </form>
      <button
        type="button"
        role="menuitem"
        className="mt-2 h-8 w-full rounded-md px-2 text-start text-caption text-muted-foreground hover:bg-muted"
        onClick={() => choose(null)}
      >
        {t`Use theme color`}
      </button>
    </div>
  );
}
