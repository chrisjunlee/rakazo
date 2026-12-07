// @vitest-environment jsdom

import type { Bot } from "@rakazo/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SpaceQueries } from "../../../lib/query/query";
import { createQueryRoot } from "../../../lib/query/query-root.test-support";
import type { createSpaceRpc } from "../../../lib/query/rpc";
import { MultiviewTile } from "./MultiviewTile";

const useMultiviewTileSpy = vi.fn();

vi.mock("@lingui/core/macro", () => ({
  t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values),
}));

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values),
  }),
}));

vi.mock("./use-multiview-tile", () => ({
  useMultiviewTile: (args: unknown) => {
    useMultiviewTileSpy(args);
    return {
      thread: { messageScroll: { current: null } },
      view: { activeSnapshot: null },
      running: false,
      loadingOlder: false,
      followRequest: 0,
      loadOlder: vi.fn(),
      computerState: { booting: false, screenFrameKey: 0, setScreenFrame: vi.fn() },
      computerControls: {
        embeddedScreenUrl: null,
        hasControl: false,
        computerScreenError: null,
        computerBooting: null,
        onOpenComputer: vi.fn(),
        onReleaseComputer: vi.fn(),
        takeDockedControl: vi.fn(),
      },
      computer: null,
      wakeComputer: vi.fn(),
      powerOff: { pending: false, error: null, run: vi.fn() },
      send: { pending: false, error: null, run: vi.fn() },
      stop: { pending: false, run: vi.fn() },
      answerMessage: vi.fn(),
      reactToMessage: vi.fn(),
      refreshThread: vi.fn(),
    };
  },
}));

vi.mock("./use-watched-chat", () => ({
  useWatchedChat: () => {},
}));

vi.mock("./MultiviewMiniChat", () => ({
  MultiviewMiniChat: () => <div data-testid="mini-chat" />,
}));

let container: HTMLDivElement;
let root: ReturnType<typeof createQueryRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
  useMultiviewTileSpy.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createQueryRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function dispatchDrag(
  target: EventTarget,
  type: string,
  dataTransfer?: Omit<Partial<DataTransfer>, "files" | "items"> & {
    files?: File[];
    items?: never[];
  },
) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", {
    value: dataTransfer
      ? {
          types: dataTransfer.types ?? [],
          dropEffect: "none",
          ...dataTransfer,
          items: (dataTransfer.items ?? []) as unknown as DataTransferItemList,
          files: (dataTransfer.files ?? []) as unknown as FileList,
        }
      : null,
  });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

it("shows a drop overlay and sends dropped files to the Multiview tile's bot", () => {
  const bot = {
    id: "b1",
    spaceId: "space-1",
    name: "Alpha",
    color: "blue",
    computerMode: "dedicated",
    archivedAt: null,
  } as Bot;
  const onDropFiles = vi.fn();

  act(() => {
    root.render(
      <MultiviewTile
        bot={bot}
        bots={[bot]}
        botsRef={{ current: [bot] }}
        archivedBots={[]}
        rpc={{} as ReturnType<typeof createSpaceRpc>}
        queries={{} as SpaceQueries}
        meId="u1"
        streamReplies
        showToolActivity={false}
        sandboxProvider="docker"
        maximizedHere={false}
        isMobile={false}
        chatHeight={undefined}
        canRemove={false}
        onChangeChatHeight={vi.fn()}
        onSwapBot={vi.fn()}
        onRemoveTile={vi.fn()}
        onMaximize={vi.fn()}
        onOpenFullChat={vi.fn()}
        onOpenBot={vi.fn()}
        refreshBots={vi.fn()}
        onBotUpdated={vi.fn()}
        onUpgrade={vi.fn()}
        onSeen={vi.fn()}
        modelPicker={null}
        onDropFiles={onDropFiles}
      />,
    );
  });

  const tile = container.querySelector('[data-testid="multiview-tile-b1"]')!;
  const file = new File(["tile text"], "tile.txt", { type: "text/plain" });
  const fileDrag = { types: ["Files"], items: [], files: [file] };

  dispatchDrag(tile, "dragenter", fileDrag);
  expect(tile.querySelector('[data-testid="multiview-file-drop-overlay"]')).not.toBeNull();

  const overEvent = dispatchDrag(tile, "dragover", fileDrag);
  expect(overEvent.defaultPrevented).toBe(true);

  dispatchDrag(tile, "drop", fileDrag);
  expect(tile.querySelector('[data-testid="multiview-file-drop-overlay"]')).toBeNull();
  expect(onDropFiles).toHaveBeenCalledExactlyOnceWith(bot, [file]);
});

it("sets screenActive=false and omits the screen box in text layout", () => {
  const bot = {
    id: "b1",
    spaceId: "space-1",
    name: "Alpha",
    color: "blue",
    computerMode: "dedicated",
    archivedAt: null,
  } as Bot;

  act(() => {
    root.render(
      <MultiviewTile
        bot={bot}
        bots={[bot]}
        botsRef={{ current: [bot] }}
        archivedBots={[]}
        rpc={{} as ReturnType<typeof createSpaceRpc>}
        queries={{} as SpaceQueries}
        meId="u1"
        streamReplies
        showToolActivity={false}
        sandboxProvider="docker"
        maximizedHere={false}
        isMobile={false}
        layout="text"
        chatHeight={undefined}
        canRemove={false}
        onChangeChatHeight={vi.fn()}
        onSwapBot={vi.fn()}
        onRemoveTile={vi.fn()}
        onMaximize={vi.fn()}
        onOpenFullChat={vi.fn()}
        onOpenBot={vi.fn()}
        refreshBots={vi.fn()}
        onBotUpdated={vi.fn()}
        onUpgrade={vi.fn()}
        onSeen={vi.fn()}
        modelPicker={null}
      />,
    );
  });

  expect(useMultiviewTileSpy).toHaveBeenCalledWith(
    expect.objectContaining({ screenActive: false }),
  );
  expect(container.querySelector('[data-testid="multiview-screen-b1"]')).toBeNull();
});
