// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_NEXT_ATTENTION_SHORTCUT,
  nextAttentionShortcutPreference,
} from "../../lib/preferences/attention-shortcut-pref";
import { AttentionShortcutControl } from "./AttentionShortcutControl";

i18n.load("en", {});
i18n.activate("en");

afterEach(() => {
  nextAttentionShortcutPreference.set(DEFAULT_NEXT_ATTENTION_SHORTCUT);
  localStorage.clear();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

async function mountControl(apple = true) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      createElement(I18nProvider, { i18n }, createElement(AttentionShortcutControl, { apple })),
    ),
  );
  return {
    host,
    unmount: () => act(async () => root.unmount()),
  };
}

describe("AttentionShortcutControl", () => {
  it("shows default Ctrl+` keys, records a custom shortcut, and resets back to default", async () => {
    const { host, unmount } = await mountControl(false);
    const keys = () =>
      [...host.querySelectorAll('[data-testid="next-attention-shortcut-keys"] kbd')].map(
        (node) => node.textContent,
      );
    expect(keys()).toEqual(["Ctrl", "`"]);
    expect(host.querySelector('[data-testid="next-attention-shortcut-reset"]')).toBeNull();

    const changeBtn = host.querySelector<HTMLButtonElement>(
      '[data-testid="next-attention-shortcut-change"]',
    )!;
    await act(async () => changeBtn.click());
    expect(keys()).toEqual(["Press keys…"]);

    // Escape cancels recording without changing the binding.
    await act(async () => {
      changeBtn.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    expect(keys()).toEqual(["Ctrl", "`"]);

    // Record Ctrl+Shift+U.
    await act(async () => changeBtn.click());
    await act(async () => {
      changeBtn.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "U",
          code: "KeyU",
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(keys()).toEqual(["Ctrl", "Shift", "U"]);
    expect(nextAttentionShortcutPreference.get()).toEqual({
      code: "KeyU",
      ctrl: true,
      meta: false,
      alt: false,
      shift: true,
    });

    // Reset restores Ctrl+`.
    const resetBtn = host.querySelector<HTMLButtonElement>(
      '[data-testid="next-attention-shortcut-reset"]',
    )!;
    expect(resetBtn).not.toBeNull();
    await act(async () => resetBtn.click());
    expect(keys()).toEqual(["Ctrl", "`"]);
    expect(nextAttentionShortcutPreference.get()).toEqual(DEFAULT_NEXT_ATTENTION_SHORTCUT);
    await unmount();
  });
});
