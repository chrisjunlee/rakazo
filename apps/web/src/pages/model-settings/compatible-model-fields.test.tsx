// @vitest-environment jsdom

import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  MODEL_ORDER_STORAGE_KEY,
  modelOrderPreference,
} from "../../lib/models/model-order-preference";
import { CompatibleModelFields } from "./compatible-model-fields";

const rows = (count: number) => Array.from({ length: count }, (_, index) => `model-${index + 1}`);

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

function props(compatibleRows: string[], enabledModelIds: string[], modelId = "") {
  return {
    resetOpenAiCompatibleProbe: () => {},
    headerRows: null,
    setHeaderRows: () => {},
    savedHeaderEndpointMatches: false,
    credential: undefined,
    baseUrl: "http://127.0.0.1:8000/v1",
    endpointPreset: undefined,
    busy: false,
    cancelOAuthAttempt: () => {},
    compatibleRows,
    enabledModelIds,
    modelId,
    setModelId: () => {},
    typingAt: null,
    setTypingAt: () => {},
    discoverModels: () => {},
    probeError: null,
    probeLabels: undefined,
    probeModels: [],
    probing: false,
    selectionRevisionRef: { current: 0 },
    setEnabledModelIds: () => {},
    setError: () => {},
    setNotice: () => {},
    updateBaseUrl: () => {},
    apiProtocol: "chat-completions" as const,
    updateApiProtocol: () => {},
  };
}

async function renderFields(
  initialRows: string[],
  modelId = "",
  probeLabels?: Record<string, string>,
  modelKey?: (id: string) => string,
) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  let changeRows = (_rows: string[]) => {};
  function Fields() {
    const [enabled, setEnabled] = useState<string[]>([]);
    const [compatibleRows, setCompatibleRows] = useState(initialRows);
    changeRows = setCompatibleRows;
    return (
      <CompatibleModelFields
        {...props(compatibleRows, enabled, modelId)}
        probeLabels={probeLabels}
        modelKey={modelKey}
        setEnabledModelIds={(update) =>
          setEnabled((current) => (typeof update === "function" ? update(current) : update))
        }
      />
    );
  }
  await act(async () => root.render(<Fields />));
  return {
    container,
    async setRows(rows: string[]) {
      await act(async () => changeRows(rows));
    },
    async unmount() {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

function search() {
  return document.querySelector<HTMLInputElement>('input[aria-label="Search models"]');
}

function modelRows(container: HTMLElement) {
  return [
    ...(container
      .querySelector('[data-testid="compatible-model-rows"]')
      ?.querySelectorAll('[data-slot="checkbox"]') ?? []),
  ];
}

function visibleRows(container: HTMLElement) {
  return modelRows(container).map((checkbox) => checkbox.parentElement?.textContent?.trim());
}

function rowCheckbox(container: HTMLElement, id: string) {
  return modelRows(container).find(
    (checkbox) => checkbox.parentElement?.textContent?.trim() === id,
  ) as HTMLElement | undefined;
}

async function typeInto(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("leaves a short discovered list without a search field", async () => {
  const view = await renderFields(rows(3));
  try {
    expect(visibleRows(view.container)).toEqual(["model-1", "model-2", "model-3"]);
    expect(search()).toBeNull();
  } finally {
    await view.unmount();
  }
});

it("finds a server model by name or id and shows its name", async () => {
  const view = await renderFields(rows(12), "", { "model-7": "Fast Chat" });
  try {
    for (const query of ["Fast", "model-7"]) {
      await typeInto(search() as HTMLInputElement, query);
      expect(visibleRows(view.container)).toEqual(["Fast Chat"]);
    }
  } finally {
    await view.unmount();
  }
});

it("filters a long discovered list and keeps hidden ticks", async () => {
  const view = await renderFields(rows(12));
  try {
    const input = search();
    if (!input) throw new Error("Missing model search");
    expect(visibleRows(view.container)).toHaveLength(12);

    const ticked = rowCheckbox(view.container, "model-7");
    if (!ticked) throw new Error("Missing model-7 row");
    await act(async () => ticked.click());
    expect(ticked.getAttribute("aria-checked")).toBe("true");

    await typeInto(input, "model-1");
    expect(visibleRows(view.container)).toEqual(["model-1", "model-10", "model-11", "model-12"]);

    await typeInto(input, "model-7");
    expect(visibleRows(view.container)).toEqual(["model-7"]);
    expect(rowCheckbox(view.container, "model-7")?.getAttribute("aria-checked")).toBe("true");

    await typeInto(input, "nothing-matches");
    expect(visibleRows(view.container)).toEqual([]);
    expect(view.container.textContent).toContain("No matching models");

    await typeInto(input, "");
    expect(visibleRows(view.container)).toHaveLength(12);
    expect(rowCheckbox(view.container, "model-7")?.getAttribute("aria-checked")).toBe("true");
  } finally {
    await view.unmount();
  }
});

it("keeps the search reachable when the list shrinks under a query", async () => {
  const view = await renderFields(rows(12));
  try {
    const input = search();
    if (!input) throw new Error("Missing model search");
    await typeInto(input, "model-1");
    expect(visibleRows(view.container)).toEqual(["model-1", "model-10", "model-11", "model-12"]);

    await view.setRows(rows(3));
    expect(search()).not.toBeNull();
    expect(visibleRows(view.container)).toEqual(["model-1"]);

    await view.setRows([]);
    expect(search()).not.toBeNull();
    expect(view.container.textContent).toContain("No matching models");

    await typeInto(search() as HTMLInputElement, "");
    expect(search()).toBeNull();
    expect(visibleRows(view.container)).toEqual([]);
  } finally {
    await view.unmount();
  }
});

it("says how many selected models the search hides", async () => {
  const view = await renderFields(rows(12));
  try {
    const input = search();
    if (!input) throw new Error("Missing model search");
    const ticked = rowCheckbox(view.container, "model-7");
    if (!ticked) throw new Error("Missing model-7 row");
    await act(async () => ticked.click());

    await typeInto(input, "model-1");
    expect(view.container.textContent).toContain("1 selected model is hidden by your search");

    await typeInto(input, "model-7");
    expect(view.container.textContent).not.toContain("hidden by your search");

    await typeInto(input, "");
    expect(view.container.textContent).not.toContain("hidden by your search");
  } finally {
    await view.unmount();
  }
});

it("counts the main model when the search hides it", async () => {
  const view = await renderFields(rows(12), "model-2");
  try {
    const input = search();
    if (!input) throw new Error("Missing model search");

    await typeInto(input, "model-1");
    expect(view.container.textContent).toContain("1 selected model is hidden by your search");

    await typeInto(input, "model-2");
    expect(view.container.textContent).not.toContain("hidden by your search");
  } finally {
    await view.unmount();
  }
});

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

function labelFor(container: HTMLElement, text: string) {
  return [
    ...container.querySelectorAll<HTMLLabelElement>('[data-testid="compatible-model-rows"] label'),
  ].find((label) => label.textContent?.trim() === text);
}

function resetButton(container: HTMLElement) {
  return [...container.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === "Reset to defaults",
  );
}

it("reorders enabled models via drag-and-drop without toggling checkboxes and persists", async () => {
  const view = await renderFields(["alpha", "beta", "gamma"], "alpha");
  try {
    expect(visibleRows(view.container)).toEqual(["alpha", "beta", "gamma"]);
    expect(resetButton(view.container)).toBeUndefined();
    // Default model checkbox stays disabled-checked while its row is draggable.
    expect(rowCheckbox(view.container, "alpha")?.getAttribute("aria-checked")).toBe("true");
    expect(rowCheckbox(view.container, "alpha")?.getAttribute("aria-disabled")).toBe("true");
    expect(
      labelFor(view.container, "alpha")?.querySelector<HTMLInputElement>('input[type="checkbox"]')
        ?.disabled,
    ).toBe(true);
    expect(labelFor(view.container, "alpha")?.getAttribute("draggable")).toBe("true");

    const dragged = labelFor(view.container, "gamma")!;
    const target = labelFor(view.container, "alpha")!;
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

    expect(visibleRows(view.container)).toEqual(["gamma", "alpha", "beta"]);
    expect(JSON.parse(localStorage.getItem(MODEL_ORDER_STORAGE_KEY) ?? "[]")).toEqual([
      "openai-compatible::gamma",
      "openai-compatible::alpha",
      "openai-compatible::beta",
    ]);
    expect(rowCheckbox(view.container, "gamma")?.getAttribute("aria-checked")).toBe("false");
    expect(rowCheckbox(view.container, "alpha")?.getAttribute("aria-checked")).toBe("true");
    expect(rowCheckbox(view.container, "alpha")?.getAttribute("aria-disabled")).toBe("true");

    // Stray post-drag click on the dragged label or its checkbox is suppressed.
    await act(async () => {
      rowCheckbox(view.container, "gamma")!.click();
    });
    expect(rowCheckbox(view.container, "gamma")?.getAttribute("aria-checked")).toBe("false");

    // A subsequent normal click toggles the checkbox again.
    await act(async () => {
      rowCheckbox(view.container, "gamma")!.click();
    });
    expect(rowCheckbox(view.container, "gamma")?.getAttribute("aria-checked")).toBe("true");

    // Dragging beta after alpha works too.
    const secondDrag = labelFor(view.container, "beta")!;
    const secondTarget = labelFor(view.container, "alpha")!;
    mockRect(secondTarget);
    await act(async () => {
      secondDrag.dispatchEvent(dragEvent("dragstart"));
      secondTarget.dispatchEvent(dragEvent("dragover", 135));
    });
    expect(secondTarget.getAttribute("data-drop-edge")).toBe("after");
    await act(async () => {
      secondTarget.dispatchEvent(dragEvent("drop", 135));
      secondDrag.dispatchEvent(dragEvent("dragend"));
    });
    expect(visibleRows(view.container)).toEqual(["gamma", "alpha", "beta"]);

    // Reset clears custom order and restores default order.
    const reset = resetButton(view.container);
    expect(reset).toBeDefined();
    await act(async () => reset!.click());
    expect(localStorage.getItem(MODEL_ORDER_STORAGE_KEY)).toBeNull();
    expect(visibleRows(view.container)).toEqual(["alpha", "beta", "gamma"]);
    expect(resetButton(view.container)).toBeUndefined();
  } finally {
    await view.unmount();
  }
});

it("supports Alt+ArrowUp and Alt+ArrowDown keyboard reordering", async () => {
  const view = await renderFields(["alpha", "beta", "gamma"]);
  try {
    const betaCheckbox = rowCheckbox(view.container, "beta")!;
    await act(async () => {
      betaCheckbox.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowUp",
          altKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(visibleRows(view.container)).toEqual(["beta", "alpha", "gamma"]);
    expect(modelOrderPreference.get()).toEqual([
      "openai-compatible::beta",
      "openai-compatible::alpha",
      "openai-compatible::gamma",
    ]);

    await act(async () => {
      rowCheckbox(view.container, "beta")!.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowDown",
          altKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(visibleRows(view.container)).toEqual(["alpha", "beta", "gamma"]);
  } finally {
    await view.unmount();
  }
});

it("preserves custom order during search, disables dragging, and uses custom modelKey parity", async () => {
  const keyFor = (id: string) =>
    id === "model-3" ? "openai-compatible@cred-a::model-3" : `openai-compatible::${id}`;
  modelOrderPreference.set(["openai-compatible@cred-a::model-3", "openai-compatible::model-1"]);
  const view = await renderFields(rows(12), "", undefined, keyFor);
  try {
    expect(visibleRows(view.container).slice(0, 3)).toEqual(["model-3", "model-1", "model-2"]);
    await typeInto(search() as HTMLInputElement, "model-");
    expect(visibleRows(view.container).slice(0, 2)).toEqual(["model-3", "model-1"]);
    expect(labelFor(view.container, "model-3")?.getAttribute("draggable")).toBe("false");
    expect(resetButton(view.container)).toBeUndefined();

    // Drag attempt during search does not mutate saved order.
    await act(async () => {
      labelFor(view.container, "model-1")!.dispatchEvent(dragEvent("dragstart"));
      labelFor(view.container, "model-3")!.dispatchEvent(dragEvent("drop", 105));
    });
    expect(modelOrderPreference.get()).toEqual([
      "openai-compatible@cred-a::model-3",
      "openai-compatible::model-1",
    ]);
  } finally {
    await view.unmount();
  }
});
