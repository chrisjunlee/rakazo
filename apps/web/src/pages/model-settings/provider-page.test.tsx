// @vitest-environment jsdom

import type { ConnectionModel } from "@rakazo/core";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  MODEL_ORDER_STORAGE_KEY,
  modelOrderPreference,
} from "../../lib/models/model-order-preference";
import { ProviderPage } from "./provider-page";

const makeModels = (count: number): ConnectionModel[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `model-${index + 1}`,
    label: `Model ${index + 1}`,
  }));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  localStorage.clear();
  modelOrderPreference.set([]);
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

async function renderPage(models: ConnectionModel[], modelKey?: (id: string) => string) {
  const onOpenModel = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <ProviderPage
        title="LiteLLM"
        connection={<div>Connection</div>}
        footer={<div>Footer</div>}
        models={models}
        modelKey={modelKey ?? ((id) => `openai-compatible::${id}`)}
        onBack={() => {}}
        onOpenModel={onOpenModel}
      />,
    );
  });
  return {
    container,
    onOpenModel,
    async unmount() {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

function listItems(container: HTMLElement) {
  return [...container.querySelectorAll<HTMLLIElement>('[data-testid="model-provider-models"] li')];
}

function rowLabels(container: HTMLElement) {
  return [
    ...container.querySelectorAll<HTMLButtonElement>(
      '[data-testid="model-provider-models"] ul button',
    ),
  ].map((button) => button.textContent?.trim());
}

function itemByLabel(container: HTMLElement, label: string) {
  return listItems(container).find((item) => item.textContent?.trim() === label);
}

function buttonByLabel(container: HTMLElement, label: string) {
  return [
    ...container.querySelectorAll<HTMLButtonElement>(
      '[data-testid="model-provider-models"] ul button',
    ),
  ].find((button) => button.textContent?.trim() === label);
}

function searchInput(container: HTMLElement) {
  return container.querySelector<HTMLInputElement>('input[aria-label="Search models"]');
}

function resetButton(container: HTMLElement) {
  return [...container.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === "Reset to defaults",
  );
}

function dragEvent(type: string, clientY = 0) {
  const event = new Event(type, { bubbles: true, cancelable: true }) as Event & {
    clientY: number;
    dataTransfer: {
      effectAllowed: string;
      dropEffect: string;
      setData: (k: string, v: string) => void;
    };
  };
  Object.defineProperty(event, "clientY", { value: clientY });
  Object.defineProperty(event, "dataTransfer", {
    value: { effectAllowed: "none", dropEffect: "none", setData: vi.fn() },
  });
  return event;
}

function mockRect(el: HTMLElement) {
  return vi.spyOn(el, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 100,
    top: 100,
    left: 0,
    bottom: 140,
    right: 200,
    width: 200,
    height: 40,
    toJSON: () => ({}),
  });
}

async function typeInto(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("reorders rows via drag-and-drop without opening a model page and suppresses stray click", async () => {
  const view = await renderPage([
    { id: "alpha", label: "Alpha" },
    { id: "beta", label: "Beta" },
    { id: "gamma", label: "Gamma" },
  ]);
  try {
    expect(rowLabels(view.container)).toEqual(["Alpha", "Beta", "Gamma"]);
    expect(resetButton(view.container)).toBeUndefined();

    const dragged = itemByLabel(view.container, "Gamma")!;
    const target = itemByLabel(view.container, "Alpha")!;
    mockRect(target);

    await act(async () => {
      dragged.dispatchEvent(dragEvent("dragstart"));
      target.dispatchEvent(dragEvent("dragover", 105));
    });
    expect(target.getAttribute("data-drop-edge")).toBe("before");

    await act(async () => {
      target.dispatchEvent(dragEvent("drop", 105));
      dragged.dispatchEvent(dragEvent("dragend"));
    });

    expect(view.onOpenModel).not.toHaveBeenCalled();
    expect(rowLabels(view.container)).toEqual(["Gamma", "Alpha", "Beta"]);
    expect(JSON.parse(localStorage.getItem(MODEL_ORDER_STORAGE_KEY) ?? "[]")).toEqual([
      "openai-compatible::gamma",
      "openai-compatible::alpha",
      "openai-compatible::beta",
    ]);

    // Stray post-drag click on the dragged row's button is suppressed.
    await act(async () => buttonByLabel(view.container, "Gamma")!.click());
    expect(view.onOpenModel).not.toHaveBeenCalled();

    // Subsequent normal click opens the model page.
    await act(async () => buttonByLabel(view.container, "Gamma")!.click());
    expect(view.onOpenModel).toHaveBeenCalledExactlyOnceWith("gamma");

    // Reset restores default order and clears storage.
    await act(async () => resetButton(view.container)!.click());
    expect(localStorage.getItem(MODEL_ORDER_STORAGE_KEY)).toBeNull();
    expect(rowLabels(view.container)).toEqual(["Alpha", "Beta", "Gamma"]);
  } finally {
    await view.unmount();
  }
});

it("supports Alt+ArrowUp and Alt+ArrowDown keyboard reordering", async () => {
  const view = await renderPage([
    { id: "alpha", label: "Alpha" },
    { id: "beta", label: "Beta" },
    { id: "gamma", label: "Gamma" },
  ]);
  try {
    await act(async () => {
      buttonByLabel(view.container, "Beta")!.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowUp",
          altKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(rowLabels(view.container)).toEqual(["Beta", "Alpha", "Gamma"]);
    expect(modelOrderPreference.get()).toEqual([
      "openai-compatible::beta",
      "openai-compatible::alpha",
      "openai-compatible::gamma",
    ]);

    await act(async () => {
      buttonByLabel(view.container, "Beta")!.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowDown",
          altKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(rowLabels(view.container)).toEqual(["Alpha", "Beta", "Gamma"]);
  } finally {
    await view.unmount();
  }
});

it("preserves custom order during search, disables dragging, and respects pinned keys", async () => {
  const keyFor = (id: string) =>
    id === "model-3" ? "openai-compatible@cred-a::model-3" : `openai-compatible::${id}`;
  modelOrderPreference.set(["openai-compatible@cred-a::model-3", "openai-compatible::model-1"]);
  const view = await renderPage(makeModels(12), keyFor);
  try {
    expect(rowLabels(view.container).slice(0, 3)).toEqual(["Model 3", "Model 1", "Model 2"]);

    await typeInto(searchInput(view.container) as HTMLInputElement, "Model ");
    expect(rowLabels(view.container).slice(0, 2)).toEqual(["Model 3", "Model 1"]);
    expect(itemByLabel(view.container, "Model 3")?.getAttribute("draggable")).toBe("false");
    expect(resetButton(view.container)).toBeUndefined();

    // Drag attempt during search does not mutate saved order.
    await act(async () => {
      itemByLabel(view.container, "Model 1")!.dispatchEvent(dragEvent("dragstart"));
      itemByLabel(view.container, "Model 3")!.dispatchEvent(dragEvent("drop", 105));
    });
    expect(modelOrderPreference.get()).toEqual([
      "openai-compatible@cred-a::model-3",
      "openai-compatible::model-1",
    ]);
  } finally {
    await view.unmount();
  }
});
