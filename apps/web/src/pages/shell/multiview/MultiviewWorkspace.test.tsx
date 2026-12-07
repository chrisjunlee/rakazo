// @vitest-environment jsdom
import type { Bot } from "@rakazo/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SpaceQueries } from "../../../lib/query/query";
import type { createSpaceRpc } from "../../../lib/query/rpc";
import { MultiviewWorkspace } from "./MultiviewWorkspace";
import { useMultiviewTiles } from "./use-multiview-tiles";

vi.mock("@lingui/core/macro", () => ({
  t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values),
}));

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values),
  }),
}));

vi.mock("./MultiviewTile", () => ({
  MultiviewTile: ({
    bot,
    onSwapBot,
    screenOnTop,
    layout,
  }: {
    bot: Bot;
    onSwapBot: (next: string) => void;
    screenOnTop?: boolean;
    layout?: string;
  }) => (
    <div
      data-testid={`tile-${bot.id}`}
      data-screen-on-top={screenOnTop || undefined}
      data-layout={layout}
    >
      <span>{bot.name}</span>
      <button type="button" onClick={() => onSwapBot("b4")}>
        swap-{bot.id}
      </button>
    </div>
  ),
}));

function makeBot(id: string, name: string): Bot {
  return {
    id,
    spaceId: "space-1",
    name,
    color: "blue",
    computerMode: "dedicated",
    archivedAt: null,
  } as Bot;
}

const bots = [
  makeBot("b1", "Alpha"),
  makeBot("b2", "Beta"),
  makeBot("b3", "Gamma"),
  makeBot("b4", "Delta"),
];

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function WorkspaceHarness({ isMobile, onExit }: { isMobile: boolean; onExit: () => void }) {
  const tiles = useMultiviewTiles({ spaceId: "space-1", bots, activeBotId: "b1", open: true });
  return (
    <MultiviewWorkspace
      spaceId="space-1"
      isMobile={isMobile}
      drawerOpen={false}
      covered={false}
      bots={bots}
      botsRef={{ current: bots }}
      archivedBots={[]}
      activeBotId="b1"
      rpc={{} as ReturnType<typeof createSpaceRpc>}
      queries={{} as SpaceQueries}
      meId="user-1"
      streamReplies
      showToolActivity={false}
      sandboxProvider="docker"
      maximizedBotId={null}
      onOpenNavigation={vi.fn()}
      onMaximize={vi.fn()}
      onOpenFullChat={vi.fn()}
      onOpenBot={vi.fn()}
      onCreateBot={vi.fn()}
      onExit={onExit}
      refreshBots={vi.fn(async () => {})}
      onBotUpdated={vi.fn()}
      onUpgrade={vi.fn()}
      onSeen={vi.fn()}
      tiles={tiles}
      modelPicker={null}
    />
  );
}

function renderWorkspace(isMobile: boolean, onExit = vi.fn()) {
  act(() => root.render(<WorkspaceHarness isMobile={isMobile} onExit={onExit} />));
  return { onExit };
}

it("switches between 2, 3, and 4 tiles on desktop and exits cleanly", () => {
  const { onExit } = renderWorkspace(false);
  expect(container.querySelectorAll('[data-testid^="tile-"]')).toHaveLength(2);

  const btn4 = [...container.querySelectorAll("button")].find((b) => b.textContent === "4")!;
  act(() => btn4.click());
  expect(container.querySelectorAll('[data-testid^="tile-"]')).toHaveLength(4);

  const btn3 = [...container.querySelectorAll("button")].find((b) => b.textContent === "3")!;
  act(() => btn3.click());
  expect(container.querySelectorAll('[data-testid^="tile-"]')).toHaveLength(3);

  const exit = container.querySelector<HTMLButtonElement>('[data-testid="exit-multiview"]')!;
  act(() => exit.click());
  expect(onExit).toHaveBeenCalledTimes(1);
});

it("puts four large screens in columns, each above its chat, and remembers it", () => {
  renderWorkspace(false);
  const button = (label: string) =>
    container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  act(() => [...container.querySelectorAll("button")].find((b) => b.textContent === "4")!.click());
  expect(container.querySelectorAll("[data-screen-on-top]")).toHaveLength(0);

  act(() => button("Switch to 4 columns")!.click());
  expect(container.querySelectorAll("[data-screen-on-top]")).toHaveLength(4);
  expect(JSON.parse(localStorage.getItem("rakazo.multiview:space-1")!).fourLayout).toBe("columns");

  act(() => button("Switch to 2 by 2")!.click());
  expect(container.querySelectorAll("[data-screen-on-top]")).toHaveLength(0);
});

/** The sidebar row a drag starts from, as the roster marks it. */
function startRosterDrag(botId: string) {
  const row = document.createElement("button");
  row.dataset.rosterBotId = botId;
  document.body.append(row);
  act(() => void row.dispatchEvent(new Event("dragstart", { bubbles: true })));
  return {
    end: () => {
      act(() => void row.dispatchEvent(new Event("dragend", { bubbles: true })));
      row.remove();
    },
  };
}

const dropTargets = () => container.querySelectorAll<HTMLElement>("[data-multiview-drop]");

function fireDrag(target: HTMLElement, type: string) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: { dropEffect: "none" } });
  act(() => void target.dispatchEvent(event));
  return event;
}

it("shows a bot dragged from the sidebar in the tile it is dropped on", () => {
  renderWorkspace(false);
  const drag = startRosterDrag("b3");
  const second = dropTargets()[1]!;
  expect(fireDrag(second, "dragover").defaultPrevented).toBe(true);
  fireDrag(second, "drop");
  drag.end();

  expect(
    [...container.querySelectorAll('[data-testid^="tile-"]')].map((tile) =>
      tile.getAttribute("data-testid"),
    ),
  ).toEqual(["tile-b1", "tile-b3"]);
  expect(dropTargets()).toHaveLength(0);
});

it("offers tiles as drop targets only while one of this Space's bots is dragged", () => {
  renderWorkspace(false);
  expect(dropTargets()).toHaveLength(0);

  const elsewhere = startRosterDrag("other-space-bot");
  expect(dropTargets()).toHaveLength(0);
  elsewhere.end();

  const drag = startRosterDrag("b3");
  expect(dropTargets()).toHaveLength(2);
  drag.end();
  expect(dropTargets()).toHaveLength(0);
});

it("caps mobile at 2 simultaneous screens and pages to screens 3 and 4", () => {
  localStorage.setItem(
    "rakazo.multiview:space-1",
    JSON.stringify({
      tileBotIds: ["b1", "b2", "b3", "b4"],
      threeLayout: "columns",
      chatHeights: {},
    }),
  );
  renderWorkspace(true);
  expect(container.querySelector('[data-testid="tile-b1"]')).not.toBeNull();
  expect(container.querySelector('[data-testid="tile-b2"]')).not.toBeNull();
  expect(container.querySelector('[data-testid="tile-b3"]')).toBeNull();

  const page2 = [...container.querySelectorAll("button")].find((b) => b.textContent === "3, 4")!;
  act(() => page2.click());
  expect(container.querySelector('[data-testid="tile-b1"]')).toBeNull();
  expect(container.querySelector('[data-testid="tile-b3"]')).not.toBeNull();
  expect(container.querySelector('[data-testid="tile-b4"]')).not.toBeNull();
});
