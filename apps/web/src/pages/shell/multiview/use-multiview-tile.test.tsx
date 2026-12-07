// @vitest-environment jsdom
import type { Bot, ThreadSnapshot } from "@rakazo/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SpaceQueries } from "../../../lib/query/query";
import { createQueryRoot } from "../../../lib/query/query-root.test-support";
import type { createSpaceRpc } from "../../../lib/query/rpc";
import { useMultiviewTile } from "./use-multiview-tile";

vi.mock("@lingui/core/macro", () => ({
  t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values),
}));

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values),
  }),
}));

let container: HTMLDivElement;
let root: ReturnType<typeof createQueryRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createQueryRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const bot = {
  id: "b1",
  spaceId: "space-1",
  name: "Alpha",
  color: "blue",
  computerMode: "dedicated",
  archivedAt: null,
} as Bot;

const runningSnapshot = {
  threadId: "t1",
  botId: "b1",
  cursor: 1,
  messages: [],
  runs: [],
  run: null,
  olderCursor: null,
  computer: {
    botId: "b1",
    state: "running",
    kind: "sandbox",
    controlHolder: "none",
  },
} as unknown as ThreadSnapshot;

function makeRpc() {
  const screenUrl = vi.fn(async () => ({
    url: "https://screen.example/novnc/session/view/9999999999.a",
  }));
  const threadsGet = vi.fn(async () => runningSnapshot);
  const threadsHead = vi.fn(async () => ({ cursor: 1 }));
  return {
    screenUrl,
    rpc: {
      threads: {
        get: threadsGet,
        head: threadsHead,
        subscribe: async () =>
          (async function* () {
            await new Promise(() => {});
          })(),
      },
      computer: {
        screenUrl,
      },
    } as unknown as ReturnType<typeof createSpaceRpc>,
  };
}

const queries = {
  threads: {
    get: {
      queryKey: ({ input }: { input: { botId: string } }) => ["threads", "get", input.botId],
    },
  },
} as unknown as SpaceQueries;

function Harness({
  rpc,
  screenActive,
}: {
  rpc: ReturnType<typeof createSpaceRpc>;
  screenActive: boolean;
}) {
  useMultiviewTile({
    bot,
    bots: [bot],
    botsRef: { current: [bot] },
    archivedBots: [],
    rpc,
    queries,
    meId: "u1",
    streamReplies: true,
    sandboxProvider: "docker",
    screenActive,
    refreshBots: vi.fn(async () => {}),
    onUpgrade: vi.fn(),
    onSendError: vi.fn(),
  });
  return null;
}

it("makes zero computer.screenUrl RPCs when screenActive is false (text layout)", async () => {
  const { rpc, screenUrl } = makeRpc();
  await act(async () => {
    root.render(<Harness rpc={rpc} screenActive={false} />);
  });
  await act(async () => {
    await Promise.resolve();
  });
  expect(screenUrl).not.toHaveBeenCalled();
});

it("calls computer.screenUrl when screenActive is true and computer is running", async () => {
  const { rpc, screenUrl } = makeRpc();
  await act(async () => {
    root.render(<Harness rpc={rpc} screenActive={true} />);
  });
  await act(async () => {
    await Promise.resolve();
  });
  expect(screenUrl).toHaveBeenCalled();
});
