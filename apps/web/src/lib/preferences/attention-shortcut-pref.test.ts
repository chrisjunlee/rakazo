// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_NEXT_ATTENTION_SHORTCUT,
  isDefaultShortcutBinding,
  matchesShortcutBinding,
  nextAttentionShortcutPreference,
  parseShortcutBinding,
  serializeShortcutBinding,
  shortcutBindingFromEvent,
  shortcutBindingKeys,
} from "./attention-shortcut-pref";

afterEach(() => {
  nextAttentionShortcutPreference.set(DEFAULT_NEXT_ATTENTION_SHORTCUT);
  localStorage.clear();
});

describe("attention-shortcut-pref", () => {
  it("defaults to Ctrl+Backquote and clears storage when reset to default", () => {
    expect(nextAttentionShortcutPreference.get()).toEqual({
      code: "Backquote",
      ctrl: true,
      meta: false,
      alt: false,
      shift: false,
    });
    expect(isDefaultShortcutBinding(nextAttentionShortcutPreference.get())).toBe(true);
    expect(serializeShortcutBinding(DEFAULT_NEXT_ATTENTION_SHORTCUT)).toBeNull();
    expect(parseShortcutBinding(null)).toEqual(DEFAULT_NEXT_ATTENTION_SHORTCUT);
    expect(parseShortcutBinding("")).toEqual(DEFAULT_NEXT_ATTENTION_SHORTCUT);
    expect(parseShortcutBinding("invalid")).toEqual(DEFAULT_NEXT_ATTENTION_SHORTCUT);
    expect(parseShortcutBinding("Shift+KeyU")).toEqual(DEFAULT_NEXT_ATTENTION_SHORTCUT);
  });

  it("round-trips custom bindings through serialize and parse", () => {
    const custom = { code: "KeyU", ctrl: false, meta: true, alt: false, shift: true };
    const raw = serializeShortcutBinding(custom);
    expect(raw).toBe("Shift+Meta+KeyU");
    expect(parseShortcutBinding(raw)).toEqual(custom);
    expect(isDefaultShortcutBinding(custom)).toBe(false);
  });

  it("matches KeyboardEvents by code and falls back to key when synthetic events omit code", () => {
    const base = {
      altKey: false,
      ctrlKey: true,
      metaKey: false,
      shiftKey: false,
      repeat: false,
      isComposing: false,
      keyCode: 0,
    };
    expect(
      matchesShortcutBinding(
        { ...base, code: "Backquote", key: "`" },
        DEFAULT_NEXT_ATTENTION_SHORTCUT,
      ),
    ).toBe(true);
    expect(
      matchesShortcutBinding({ ...base, code: "", key: "`" }, DEFAULT_NEXT_ATTENTION_SHORTCUT),
    ).toBe(true);
    expect(
      matchesShortcutBinding(
        { ...base, code: "Backquote", key: "`", shiftKey: true },
        DEFAULT_NEXT_ATTENTION_SHORTCUT,
      ),
    ).toBe(false);
    expect(
      matchesShortcutBinding(
        { ...base, code: "Backquote", key: "`", repeat: true },
        DEFAULT_NEXT_ATTENTION_SHORTCUT,
      ),
    ).toBe(false);
    expect(
      matchesShortcutBinding(
        { ...base, code: "Backquote", key: "`", isComposing: true },
        DEFAULT_NEXT_ATTENTION_SHORTCUT,
      ),
    ).toBe(false);
  });

  it("builds bindings from recorded events and rejects bare keys or pure modifiers", () => {
    const base = {
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      isComposing: false,
      keyCode: 0,
    };
    expect(shortcutBindingFromEvent({ ...base, code: "KeyU", key: "u" })).toBeNull();
    expect(
      shortcutBindingFromEvent({ ...base, code: "KeyU", key: "U", shiftKey: true }),
    ).toBeNull();
    expect(
      shortcutBindingFromEvent({ ...base, code: "ControlLeft", key: "Control", ctrlKey: true }),
    ).toBeNull();
    expect(
      shortcutBindingFromEvent({ ...base, code: "Backquote", key: "`", ctrlKey: true }),
    ).toEqual(DEFAULT_NEXT_ATTENTION_SHORTCUT);
    expect(
      shortcutBindingFromEvent({ ...base, code: "KeyU", key: "u", altKey: true, shiftKey: true }),
    ).toEqual({ code: "KeyU", ctrl: false, meta: false, alt: true, shift: true });
  });

  it("formats platform keycap labels", () => {
    expect(shortcutBindingKeys(DEFAULT_NEXT_ATTENTION_SHORTCUT, true)).toEqual(["⌃", "`"]);
    expect(shortcutBindingKeys(DEFAULT_NEXT_ATTENTION_SHORTCUT, false)).toEqual(["Ctrl", "`"]);
    const custom = { code: "KeyU", ctrl: false, meta: true, alt: true, shift: true };
    expect(shortcutBindingKeys(custom, true)).toEqual(["⌥", "⇧", "⌘", "U"]);
    expect(shortcutBindingKeys(custom, false)).toEqual(["Alt", "Shift", "Meta", "U"]);
  });

  it("persists custom preference in localStorage and removes key on reset", () => {
    const custom = { code: "KeyU", ctrl: true, meta: false, alt: false, shift: true };
    nextAttentionShortcutPreference.set(custom);
    expect(nextAttentionShortcutPreference.get()).toEqual(custom);
    expect(localStorage.getItem("rakazo.shortcut.nextAttentionChat")).toBe("Ctrl+Shift+KeyU");

    nextAttentionShortcutPreference.set(DEFAULT_NEXT_ATTENTION_SHORTCUT);
    expect(localStorage.getItem("rakazo.shortcut.nextAttentionChat")).toBeNull();
  });
});
