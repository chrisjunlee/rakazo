// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BulkBotSelection } from "./use-bulk-bot-selection";
import { useBulkBotSelection } from "./use-bulk-bot-selection";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function renderSelection(
  orderedBotIds = ["b1", "b2", "b3", "b4"],
  allBotIds = new Set(orderedBotIds),
) {
  let api!: BulkBotSelection;
  function Harness({ order, all }: { order: readonly string[]; all: ReadonlySet<string> }) {
    api = useBulkBotSelection({ orderedBotIds: order, allBotIds: all });
    return (
      <div data-testid="bots-sidebar">
        <div
          data-testid="roster-scroll"
          onPointerDown={(event) => api.handleContainerPointerDown(event, event.currentTarget)}
        >
          {order.map((id) => (
            <button key={id} type="button" data-roster-bot-id={id}>
              {id}
            </button>
          ))}
          <button type="button" data-roster-group-row="g1">
            Group
          </button>
        </div>
      </div>
    );
  }
  act(() => {
    root.render(<Harness order={orderedBotIds} all={allBotIds} />);
  });
  return {
    get: () => api,
    rerender: (nextOrder: string[], nextAll = new Set(nextOrder)) =>
      act(() => {
        root.render(<Harness order={nextOrder} all={nextAll} />);
      }),
  };
}

describe("useBulkBotSelection", () => {
  it("supports Windows-style Ctrl+click toggling, Shift+click range, Select All, and Escape", () => {
    const h = renderSelection();

    // Plain click opens chat and leaves selection empty.
    let consumed = false;
    act(() => {
      consumed = h
        .get()
        .handleBotClick("b1", { ctrlKey: false, metaKey: false, shiftKey: false }, "b1");
    });
    expect(consumed).toBe(false);
    expect([...h.get().selectedIds]).toEqual([]);

    // Ctrl+click on b3 while b1 is active keeps b1 and adds b3.
    act(() => {
      consumed = h
        .get()
        .handleBotClick("b3", { ctrlKey: true, metaKey: false, shiftKey: false }, "b1");
    });
    expect(consumed).toBe(true);
    expect([...h.get().selectedIds].sort()).toEqual(["b1", "b3"]);

    // Ctrl+click on b1 again unselects b1.
    act(() => {
      consumed = h
        .get()
        .handleBotClick("b1", { ctrlKey: true, metaKey: false, shiftKey: false }, "b1");
    });
    expect(consumed).toBe(true);
    expect([...h.get().selectedIds]).toEqual(["b3"]);

    // Shift+click on b1 selects contiguous range b1..b3.
    act(() => {
      consumed = h
        .get()
        .handleBotClick("b1", { ctrlKey: false, metaKey: false, shiftKey: true }, "b3");
    });
    expect(consumed).toBe(true);
    expect([...h.get().selectedIds].sort()).toEqual(["b1", "b2", "b3"]);

    // Toggle Select All selects everything at once, and toggling again clears it.
    act(() => {
      h.get().toggleSelectAll();
    });
    expect(h.get().allSelected).toBe(true);
    expect([...h.get().selectedIds].sort()).toEqual(["b1", "b2", "b3", "b4"]);

    act(() => {
      h.get().toggleSelectAll();
    });
    expect(h.get().allSelected).toBe(false);
    expect([...h.get().selectedIds]).toEqual([]);

    // Ctrl+A inside the sidebar selects every visible bot.
    const sidebar = container.querySelector('[data-testid="bots-sidebar"]') as HTMLElement;
    act(() => {
      sidebar.dispatchEvent(
        new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true }),
      );
    });
    expect([...h.get().selectedIds].sort()).toEqual(["b1", "b2", "b3", "b4"]);
    expect(h.get().allSelected).toBe(true);

    // Escape clears selection.
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect([...h.get().selectedIds]).toEqual([]);
    expect(h.get().allSelected).toBe(false);
  });

  it("prunes removed bots and resets selection when right-clicking an unselected bot", () => {
    const h = renderSelection();
    act(() => {
      h.get().selectAll();
    });
    expect(h.get().selectedIds.size).toBe(4);

    // Removing b4 prunes it from selection.
    h.rerender(["b1", "b2", "b3"]);
    expect([...h.get().selectedIds].sort()).toEqual(["b1", "b2", "b3"]);

    // Right-clicking a selected bot keeps the bulk selection intact.
    act(() => {
      h.get().handleBotContextMenu("b2");
    });
    expect([...h.get().selectedIds].sort()).toEqual(["b1", "b2", "b3"]);

    // Right-clicking an unselected bot clears multi-selection.
    h.rerender(["b1", "b2", "b3", "b4"]);
    act(() => {
      h.get().handleBotContextMenu("b4");
    });
    expect([...h.get().selectedIds]).toEqual([]);
  });

  it("selects bots intersecting a marquee drag box while skipping group rows", () => {
    const h = renderSelection();
    const scrollEl = container.querySelector('[data-testid="roster-scroll"]') as HTMLDivElement;
    vi.spyOn(scrollEl, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      right: 260,
      bottom: 400,
      width: 260,
      height: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    Object.defineProperty(scrollEl, "scrollWidth", { value: 260, configurable: true });
    Object.defineProperty(scrollEl, "scrollHeight", { value: 400, configurable: true });

    const rects: Record<string, { top: number; bottom: number }> = {
      b1: { top: 20, bottom: 50 },
      b2: { top: 60, bottom: 90 },
      b3: { top: 100, bottom: 130 },
      b4: { top: 220, bottom: 250 },
    };
    for (const el of scrollEl.querySelectorAll<HTMLElement>("[data-roster-bot-id]")) {
      const id = el.dataset.rosterBotId!;
      const r = rects[id]!;
      vi.spyOn(el, "getBoundingClientRect").mockReturnValue({
        left: 10,
        top: r.top,
        right: 240,
        bottom: r.bottom,
        width: 230,
        height: r.bottom - r.top,
        x: 10,
        y: r.top,
        toJSON: () => ({}),
      });
    }

    // Start drag on empty space inside the scroll container over b1..b2.
    act(() => {
      scrollEl.dispatchEvent(
        new MouseEvent("pointerdown", {
          button: 0,
          clientX: 5,
          clientY: 15,
          bubbles: true,
        }),
      );
    });
    act(() => {
      window.dispatchEvent(
        new MouseEvent("pointermove", { clientX: 200, clientY: 95, bubbles: true }),
      );
    });
    expect(h.get().marqueeRect).not.toBeNull();
    expect([...h.get().selectedIds].sort()).toEqual(["b1", "b2"]);

    act(() => {
      window.dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
    });
    expect(h.get().marqueeRect).toBeNull();
    expect([...h.get().selectedIds].sort()).toEqual(["b1", "b2"]);
  });

  it("updates anchor on Ctrl+click and scopes Escape and Ctrl+A properly", () => {
    const h = renderSelection();

    // Click b1 (anchor = b1), Ctrl+click b3 (anchor becomes b3), then Shift+click b4 => b3..b4.
    act(() => {
      h.get().handleBotClick("b1", { ctrlKey: false, metaKey: false, shiftKey: false }, "b1");
    });
    act(() => {
      h.get().handleBotClick("b3", { ctrlKey: true, metaKey: false, shiftKey: false }, "b1");
    });
    act(() => {
      h.get().handleBotClick("b4", { ctrlKey: false, metaKey: false, shiftKey: true }, "b1");
    });
    expect([...h.get().selectedIds].sort()).toEqual(["b3", "b4"]);

    // Ctrl+A outside the sidebar must not hijack selection.
    const outside = document.createElement("div");
    document.body.append(outside);
    act(() => {
      outside.dispatchEvent(
        new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true }),
      );
    });
    expect([...h.get().selectedIds].sort()).toEqual(["b3", "b4"]);

    // Escape while a dialog is open must not clear selection underneath it.
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.append(dialog);
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect([...h.get().selectedIds].sort()).toEqual(["b3", "b4"]);

    dialog.remove();
    outside.remove();
  });
});
