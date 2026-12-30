// @vitest-environment jsdom

import type { ChatModelChoice } from "@rakazo/core";
import type { PopoverContent } from "@rakazo/ui-web/components/ui/popover";
import type { ComponentProps } from "react";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MODEL_ORDER_STORAGE_KEY,
  modelOrderPreference,
} from "../../../lib/models/model-order-preference";
import { ChatModelPicker } from "./chat-model-picker";

const { popoverProps } = vi.hoisted(() => ({ popoverProps: vi.fn() }));

vi.mock("@rakazo/ui-web/components/ui/popover", async (importOriginal) => {
  const actual = await importOriginal<{ PopoverContent: typeof PopoverContent }>();
  return {
    ...actual,
    PopoverContent: (props: ComponentProps<typeof PopoverContent>) => {
      popoverProps(props);
      return createElement(actual.PopoverContent, props);
    },
  };
});

/** Models of different families (`model-1a`, `model-2b`, ...), so none waits behind Show more. */
function choices(count: number): ChatModelChoice[] {
  const id = (index: number) => `vendor/model-${index + 1}${String.fromCharCode(97 + index)}`;
  return [
    { key: "", label: "Space default" },
    ...Array.from({ length: count }, (_, index) => ({
      key: `openrouter::${id(index)}`,
      label: `Model ${index + 1} (OpenRouter)`,
      provider: "openrouter",
      providerLabel: "OpenRouter",
      modelLabel: `Model ${index + 1}`,
      modelId: id(index),
    })),
  ];
}

describe("ChatModelPicker", () => {
  let root: Root;
  let container: HTMLDivElement;
  const onChange = vi.fn();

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
    Element.prototype.scrollIntoView = () => undefined;
    localStorage.clear();
    modelOrderPreference.set([]);
    onChange.mockReset();
    popoverProps.mockClear();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  const render = (list: ChatModelChoice[], value: string) =>
    act(() =>
      root.render(<ChatModelPicker id="model" choices={list} value={value} onChange={onChange} />),
    );
  const options = () => [...document.querySelectorAll('[role="option"]')];
  const search = (text: string) =>
    act(() => {
      const input = document.querySelector<HTMLInputElement>('input[aria-label="Search models"]')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

  it("lists a short list in the popover without a search box", () => {
    render(choices(9), "");
    expect(container.querySelector("select")).toBeNull();
    const trigger = container.querySelector<HTMLButtonElement>("button#model")!;
    expect(trigger.textContent).toBe("ModelSpace default");
    act(() => trigger.click());
    expect(options()).toHaveLength(10);
    expect(document.querySelector('input[aria-label="Search models"]')).toBeNull();
  });

  it("marks text-only rows and the selected model in a long list", () => {
    const list = choices(11).map((choice) =>
      choice.modelId === "vendor/model-3c" ? { ...choice, images: false } : choice,
    );
    render(list, "openrouter::vendor/model-3c");
    const trigger = container.querySelector<HTMLButtonElement>("button#model")!;
    expect(trigger.querySelector('[title="Can\'t read images"]')).not.toBeNull();
    act(() => trigger.click());
    const marked = options().filter((option) =>
      option.querySelector('[title="Can\'t read images"]'),
    );
    expect(marked.map((option) => option.textContent)).toEqual(["Model 3"]);
    expect(marked[0]?.getAttribute("aria-describedby")).toBe(
      trigger.getAttribute("aria-describedby"),
    );
  });

  it("searches a long list by name or id and picks from it", () => {
    render(choices(11), "openrouter::vendor/model-2b");
    expect(container.querySelector("select")).toBeNull();
    const trigger = container.querySelector<HTMLButtonElement>("button#model")!;
    expect(trigger.textContent).toBe("ModelModel 2 (OpenRouter)");

    act(() => trigger.click());
    expect(options()).toHaveLength(12);
    expect(document.querySelector("[cmdk-group-heading]")?.textContent).toBe("OpenRouter");
    expect(options()[1]?.textContent).toBe("Model 11");
    expect(options()[10]?.getAttribute("aria-label")).toBe("Model 2 (OpenRouter)");
    const checked = options().filter((option) => option.getAttribute("data-checked") === "true");
    expect(checked.map((option) => option.textContent)).toEqual(["Model 2"]);

    search("MODEL 1");
    expect(options().map((option) => option.textContent)).toEqual([
      "Model 11",
      "Model 10",
      "Model 1",
    ]);
    search("vendor/model-7");
    expect(options().map((option) => option.textContent)).toEqual(["Model 7"]);

    act(() => (options()[0] as HTMLElement).click());
    expect(onChange).toHaveBeenCalledExactlyOnceWith("openrouter::vendor/model-7g");
    expect(options()).toHaveLength(0);
  });

  it("starts unfiltered after its owner closes and reopens it", () => {
    const show = (open: boolean) =>
      act(() =>
        root.render(
          <ChatModelPicker
            compact
            choices={choices(11)}
            value=""
            onChange={onChange}
            open={open}
            onOpenChange={vi.fn()}
          />,
        ),
      );
    show(true);
    search("vendor/model-7");
    expect(options()).toHaveLength(1);
    show(false);
    show(true);
    expect(options()).toHaveLength(12);
  });

  it("names its keys on the compact button's tooltip, and hides it while the list is open", async () => {
    act(() =>
      root.render(
        <ChatModelPicker
          compact
          choices={choices(2)}
          value=""
          onChange={onChange}
          hint="Model ⌘⇧M"
          keyShortcuts="Meta+Shift+M"
        />,
      ),
    );
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label^="Model"]')!;
    expect(trigger.getAttribute("aria-keyshortcuts")).toBe("Meta+Shift+M");
    const tooltip = () => document.querySelector('[data-slot="tooltip-content"]');
    await act(async () => {
      trigger.dispatchEvent(new PointerEvent("pointerenter", { bubbles: true }));
      trigger.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
      trigger.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    });
    await vi.waitFor(() => expect(tooltip()?.textContent).toContain("Model ⌘⇧M"));
    act(() => trigger.click());
    expect(options().length).toBeGreaterThan(0);
    await vi.waitFor(() => expect(tooltip()).toBeNull());
  });

  it("shows each model's newest version until Show more lists the older ones", () => {
    const versions = ["4.5", "5.5", "5"].map((version) => ({
      key: `openrouter::vendor/model-${version}`,
      label: `Model ${version} (OpenRouter)`,
      provider: "openrouter",
      providerLabel: "OpenRouter",
      modelLabel: `Model ${version}`,
      modelId: `vendor/model-${version}`,
    }));
    render(versions, "");
    act(() => container.querySelector<HTMLButtonElement>("button#model")!.click());
    expect(options().map((option) => option.textContent)).toEqual(["Model 5.5", "Show more"]);
    act(() => (options()[1] as HTMLElement).click());
    expect(options().map((option) => option.textContent)).toEqual([
      "Model 5.5",
      "Model 5",
      "Model 4.5",
    ]);
  });

  it("says when nothing matches", () => {
    render(choices(11), "");
    act(() => container.querySelector<HTMLButtonElement>("button#model")!.click());
    search("no such model");
    expect(options()).toHaveLength(0);
    expect(document.querySelector("[cmdk-group-heading]")).toBeNull();
    expect(document.body.textContent).toContain("No matching models");
  });

  it("lets the popup flip vertically without switching axes", () => {
    render(choices(11), "");
    act(() => container.querySelector<HTMLButtonElement>("button#model")!.click());
    expect(popoverProps.mock.lastCall?.[0]).toMatchObject({
      side: "bottom",
      align: "start",
      collisionAvoidance: { side: "flip", align: "shift", fallbackAxisSide: "none" },
    });
  });

  describe("custom drag-and-drop model ordering", () => {
    const litellmChoices = (): ChatModelChoice[] => [
      { key: "", label: "Space default" },
      ...["deepseek-direct-flash", "grok-4.7", "qwen-apex", "deepseek-v4-pro"].map((id) => ({
        key: `openai-compatible::${id}`,
        label: `${id} (LiteLLM)`,
        provider: "openai-compatible",
        providerLabel: "LiteLLM",
        modelLabel: id,
        modelId: id,
        preserveModelOrder: true,
      })),
    ];

    const dragEvent = (type: string, clientY = 0) => {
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
    };

    const optionByText = (text: string) =>
      options().find((option) => option.textContent === text) as HTMLElement;

    const resetButton = () =>
      [...document.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === "Reset to defaults",
      );

    const mockRect = (el: HTMLElement) =>
      vi.spyOn(el, "getBoundingClientRect").mockReturnValue({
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

    it("reorders models via drag and drop without selecting or closing, suppresses stray click, and persists", () => {
      render(litellmChoices(), "");
      act(() => container.querySelector<HTMLButtonElement>("button#model")!.click());

      expect(options().map((o) => o.textContent)).toEqual([
        "Space default",
        "deepseek-direct-flash",
        "grok-4.7",
        "qwen-apex",
        "deepseek-v4-pro",
      ]);
      expect(optionByText("Space default").getAttribute("draggable")).toBe("false");
      expect(optionByText("qwen-apex").getAttribute("draggable")).toBe("true");
      expect(resetButton()).toBeUndefined();

      const dragged = optionByText("qwen-apex");
      const target = optionByText("deepseek-direct-flash");
      mockRect(target);

      act(() => {
        dragged.dispatchEvent(dragEvent("dragstart"));
        target.dispatchEvent(dragEvent("dragover", 105));
      });
      expect(target.getAttribute("data-drop-edge")).toBe("before");

      act(() => {
        target.dispatchEvent(dragEvent("drop", 105));
        dragged.dispatchEvent(dragEvent("dragend"));
      });

      expect(onChange).not.toHaveBeenCalled();
      expect(options().map((o) => o.textContent)).toEqual([
        "Space default",
        "qwen-apex",
        "deepseek-direct-flash",
        "grok-4.7",
        "deepseek-v4-pro",
      ]);
      expect(JSON.parse(localStorage.getItem(MODEL_ORDER_STORAGE_KEY) ?? "[]")).toEqual([
        "openai-compatible::qwen-apex",
        "openai-compatible::deepseek-direct-flash",
        "openai-compatible::grok-4.7",
        "openai-compatible::deepseek-v4-pro",
      ]);

      // Stray click on the dragged row right after dragend is suppressed.
      act(() => dragged.click());
      expect(onChange).not.toHaveBeenCalled();

      // Dragging grok-4.7 after deepseek-v4-pro works too.
      const secondDrag = optionByText("grok-4.7");
      const secondTarget = optionByText("deepseek-v4-pro");
      mockRect(secondTarget);
      act(() => {
        secondDrag.dispatchEvent(dragEvent("dragstart"));
        secondTarget.dispatchEvent(dragEvent("dragover", 135));
      });
      expect(secondTarget.getAttribute("data-drop-edge")).toBe("after");
      act(() => {
        secondTarget.dispatchEvent(dragEvent("drop", 135));
        secondDrag.dispatchEvent(dragEvent("dragend"));
      });
      expect(options().map((o) => o.textContent)).toEqual([
        "Space default",
        "qwen-apex",
        "deepseek-direct-flash",
        "deepseek-v4-pro",
        "grok-4.7",
      ]);

      // Normal click on another row still selects and closes.
      act(() => optionByText("deepseek-v4-pro").click());
      expect(onChange).toHaveBeenCalledExactlyOnceWith("openai-compatible::deepseek-v4-pro");
      expect(options()).toHaveLength(0);
    });

    it("applies saved order consistently across ChatModelPicker instances and resets cleanly", () => {
      modelOrderPreference.set([
        "openai-compatible::deepseek-v4-pro",
        "openai-compatible::removed-model",
        "openai-compatible::qwen-apex",
      ]);

      // Unseen model "gemini-helium" appends after ordered models; removed model is ignored.
      const list: ChatModelChoice[] = [
        ...litellmChoices(),
        {
          key: "openai-compatible::gemini-helium",
          label: "gemini-helium (LiteLLM)",
          provider: "openai-compatible",
          providerLabel: "LiteLLM",
          modelLabel: "gemini-helium",
          modelId: "gemini-helium",
          preserveModelOrder: true,
        },
      ];
      act(() =>
        root.render(
          <ChatModelPicker compact id="second" choices={list} value="" onChange={onChange} />,
        ),
      );
      act(() => container.querySelector<HTMLButtonElement>("button#second")!.click());
      expect(options().map((o) => o.textContent)).toEqual([
        "Space default",
        "deepseek-v4-pro",
        "qwen-apex",
        "deepseek-direct-flash",
        "grok-4.7",
        "gemini-helium",
      ]);

      const reset = resetButton();
      expect(reset).toBeDefined();
      act(() => reset!.click());
      expect(onChange).not.toHaveBeenCalled();
      expect(localStorage.getItem(MODEL_ORDER_STORAGE_KEY)).toBeNull();
      expect(options().map((o) => o.textContent)).toEqual([
        "Space default",
        "deepseek-direct-flash",
        "grok-4.7",
        "qwen-apex",
        "deepseek-v4-pro",
        "gemini-helium",
      ]);
      expect(resetButton()).toBeUndefined();
    });

    it("preserves custom order during search and disables dragging while filtering", () => {
      modelOrderPreference.set(["openrouter::vendor/model-3c", "openrouter::vendor/model-1a"]);
      render(choices(11), "");
      act(() => container.querySelector<HTMLButtonElement>("button#model")!.click());

      search("model");
      const filtered = options().map((o) => o.textContent);
      expect(filtered[0]).toBe("Model 3");
      expect(filtered[1]).toBe("Model 1");
      expect(optionByText("Model 3").getAttribute("draggable")).toBe("false");
      expect(resetButton()).toBeUndefined();

      // Drag attempt while searching does not mutate saved order.
      act(() => {
        optionByText("Model 1").dispatchEvent(dragEvent("dragstart"));
        optionByText("Model 3").dispatchEvent(dragEvent("drop", 105));
      });
      expect(modelOrderPreference.get()).toEqual([
        "openrouter::vendor/model-3c",
        "openrouter::vendor/model-1a",
      ]);
    });

    it("ignores cross-provider drops in multi-provider lists", () => {
      const multi: ChatModelChoice[] = [
        {
          key: "openrouter::a1",
          label: "A1 (OpenRouter)",
          provider: "openrouter",
          providerLabel: "OpenRouter",
          modelLabel: "A1",
          modelId: "a1",
          preserveModelOrder: true,
        },
        {
          key: "openrouter::a2",
          label: "A2 (OpenRouter)",
          provider: "openrouter",
          providerLabel: "OpenRouter",
          modelLabel: "A2",
          modelId: "a2",
          preserveModelOrder: true,
        },
        {
          key: "openai-compatible::b1",
          label: "B1 (LiteLLM)",
          provider: "openai-compatible",
          providerLabel: "LiteLLM",
          modelLabel: "B1",
          modelId: "b1",
          preserveModelOrder: true,
        },
      ];
      render(multi, "");
      act(() => container.querySelector<HTMLButtonElement>("button#model")!.click());
      const a1 = optionByText("A1");
      const b1 = optionByText("B1");
      mockRect(b1);
      act(() => {
        a1.dispatchEvent(dragEvent("dragstart"));
        b1.dispatchEvent(dragEvent("dragover", 105));
        b1.dispatchEvent(dragEvent("drop", 105));
        a1.dispatchEvent(dragEvent("dragend"));
      });
      expect(b1.getAttribute("data-drop-edge")).toBeNull();
      expect(modelOrderPreference.get()).toEqual([]);
    });

    it("supports Alt+ArrowUp and Alt+ArrowDown keyboard reordering", () => {
      render(litellmChoices(), "");
      act(() => container.querySelector<HTMLButtonElement>("button#model")!.click());
      const row = optionByText("grok-4.7");
      act(() => {
        row.dispatchEvent(new PointerEvent("pointermove", { bubbles: true }));
      });
      expect(row.getAttribute("data-selected")).toBe("true");
      act(() => {
        row.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "ArrowUp",
            altKey: true,
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      expect(options().map((o) => o.textContent)).toEqual([
        "Space default",
        "grok-4.7",
        "deepseek-direct-flash",
        "qwen-apex",
        "deepseek-v4-pro",
      ]);
      act(() => {
        optionByText("grok-4.7").dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "ArrowDown",
            altKey: true,
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      expect(options().map((o) => o.textContent)).toEqual([
        "Space default",
        "deepseek-direct-flash",
        "grok-4.7",
        "qwen-apex",
        "deepseek-v4-pro",
      ]);
    });

    it("keeps custom order with collapseOlderModels when collapsed and expanded", () => {
      const list: ChatModelChoice[] = [
        {
          key: "openrouter::vendor/alpha-5",
          label: "Alpha 5 (OpenRouter)",
          provider: "openrouter",
          providerLabel: "OpenRouter",
          modelLabel: "Alpha 5",
          modelId: "vendor/alpha-5",
        },
        {
          key: "openrouter::vendor/alpha-4",
          label: "Alpha 4 (OpenRouter)",
          provider: "openrouter",
          providerLabel: "OpenRouter",
          modelLabel: "Alpha 4",
          modelId: "vendor/alpha-4",
        },
        {
          key: "openrouter::vendor/beta-2",
          label: "Beta 2 (OpenRouter)",
          provider: "openrouter",
          providerLabel: "OpenRouter",
          modelLabel: "Beta 2",
          modelId: "vendor/beta-2",
        },
      ];
      modelOrderPreference.set([
        "openrouter::vendor/beta-2",
        "openrouter::vendor/alpha-4",
        "openrouter::vendor/alpha-5",
      ]);
      render(list, "");
      act(() => container.querySelector<HTMLButtonElement>("button#model")!.click());
      expect(options().map((o) => o.textContent)).toEqual(["Beta 2", "Alpha 5", "Show more"]);
      act(() => optionByText("Show more").click());
      expect(options().map((o) => o.textContent)).toEqual(["Beta 2", "Alpha 4", "Alpha 5"]);
    });
  });
});
