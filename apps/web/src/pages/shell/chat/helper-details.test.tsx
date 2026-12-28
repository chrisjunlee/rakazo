// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { deferred } from "@rakazo/core/test-async";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SubagentBlock } from "../../../components/messages/SubagentCard";
import type { HelperPanelRpc } from "./helper-details";
import { HelperPanel, SOFT_INTERRUPT_HELPER_MESSAGE } from "./helper-details";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
  i18n.load("en", {});
  i18n.activate("en");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function block(overrides: Partial<SubagentBlock> = {}): SubagentBlock {
  return {
    kind: "subagent",
    agentId: "agent-1",
    name: "Scout",
    task: "Compare options",
    status: "running",
    ...overrides,
  };
}

function makeRpc(overrides?: Partial<HelperPanelRpc["threads"]>): HelperPanelRpc {
  return {
    threads: {
      send: vi.fn(async () => ({ taskId: "t", runId: "r", seq: 2 })),
      stopHelper: vi.fn(async () => ({ ok: true })),
      ...overrides,
    },
  };
}

function renderPanel(props: Partial<Parameters<typeof HelperPanel>[0]> = {}) {
  const rpc = props.rpc ?? makeRpc();
  act(() => {
    root.render(
      <I18nProvider i18n={i18n}>
        <HelperPanel
          block={block()}
          botId="bot-1"
          sourceMessageId="msg-card-1"
          rpc={rpc}
          close={() => undefined}
          showFiles={() => undefined}
          {...props}
        />
      </I18nProvider>,
    );
  });
  return rpc;
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("HelperPanel Steer, Interrupt, and Stop", () => {
  it("submits steer instructions via threads.send with replyToMessageId and helperReply=true", async () => {
    const pendingSend = deferred<{ taskId: string; runId: string; seq: number }>();
    const send = vi.fn(() => pendingSend.promise);
    const rpc = renderPanel({ rpc: makeRpc({ send }) });

    const input = container.querySelector('[data-testid="helper-steer-input"]') as HTMLInputElement;
    const form = container.querySelector('[data-testid="helper-steer-form"]') as HTMLFormElement;
    expect(input).not.toBeNull();

    act(() => setInputValue(input, "Focus on pricing only"));
    act(() => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(input.disabled).toBe(true);
    expect(rpc.threads.send).toHaveBeenCalledExactlyOnceWith({
      botId: "bot-1",
      text: "Focus on pricing only",
      replyToMessageId: "msg-card-1",
      helperReply: true,
    });

    await act(async () => {
      pendingSend.resolve({ taskId: "t", runId: "r", seq: 3 });
      await pendingSend.promise;
    });

    expect(input.disabled).toBe(false);
    expect(input.value).toBe("");
    expect(container.querySelector('[data-testid="helper-steer-notice"]')?.textContent).toContain(
      "Steering note sent",
    );
  });

  it("shows an inline error when steering fails after the helper already finished", async () => {
    const send = vi.fn(async () => {
      throw new Error("This helper is no longer working. Check the chat for updates.");
    });
    renderPanel({ rpc: makeRpc({ send }) });

    const input = container.querySelector('[data-testid="helper-steer-input"]') as HTMLInputElement;
    const form = container.querySelector('[data-testid="helper-steer-form"]') as HTMLFormElement;

    act(() => setInputValue(input, "Skip section 2"));
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    const alert = container.querySelector('[data-testid="helper-steer-error"] [role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.textContent).toContain("no longer working");
    expect(input.value).toBe("Skip section 2");
  });

  it("distinguishes soft Interrupt (steering steer message) from hard Stop (stopHelper)", async () => {
    const rpc = renderPanel();

    const interruptBtn = container.querySelector(
      '[data-testid="helper-interrupt-button"]',
    ) as HTMLButtonElement;
    const stopBtn = container.querySelector(
      '[data-testid="helper-stop-button"]',
    ) as HTMLButtonElement;
    expect(interruptBtn).not.toBeNull();
    expect(stopBtn).not.toBeNull();

    await act(async () => {
      interruptBtn.click();
    });
    expect(rpc.threads.send).toHaveBeenCalledExactlyOnceWith({
      botId: "bot-1",
      text: SOFT_INTERRUPT_HELPER_MESSAGE,
      replyToMessageId: "msg-card-1",
      helperReply: true,
    });
    expect(rpc.threads.stopHelper).not.toHaveBeenCalled();

    await act(async () => {
      stopBtn.click();
    });
    expect(rpc.threads.stopHelper).toHaveBeenCalledExactlyOnceWith({
      botId: "bot-1",
      messageId: "msg-card-1",
    });
  });

  it("hides steer and stop controls when helper is finished or a live in-turn subagent", () => {
    renderPanel({ block: block({ status: "completed" }) });
    expect(container.querySelector('[data-testid="helper-steer-form"]')).toBeNull();
    expect(container.querySelector('[data-testid="helper-controls"]')).toBeNull();

    renderPanel({ sourceMessageId: "subagent:live-1" });
    expect(container.querySelector('[data-testid="helper-steer-form"]')).toBeNull();
    expect(container.querySelector('[data-testid="helper-controls"]')).toBeNull();
  });
});
