import { createStoredPreference } from "./stored-preference";

export type AttentionShortcutBinding = {
  /** Physical KeyboardEvent.code (e.g. "Backquote", "KeyU", "Digit1"). */
  code: string;
  ctrl: boolean;
  meta: boolean;
  alt: boolean;
  shift: boolean;
};

const NEXT_ATTENTION_SHORTCUT_STORAGE_KEY = "rakazo.shortcut.nextAttentionChat";

export const DEFAULT_NEXT_ATTENTION_SHORTCUT: AttentionShortcutBinding = {
  code: "Backquote",
  ctrl: true,
  meta: false,
  alt: false,
  shift: false,
};

const PUNCTUATION_CODE_LABELS: Record<string, { label: string; keys: readonly string[] }> = {
  Backquote: { label: "`", keys: ["`", "~"] },
  Minus: { label: "-", keys: ["-", "_"] },
  Equal: { label: "=", keys: ["=", "+"] },
  BracketLeft: { label: "[", keys: ["[", "{"] },
  BracketRight: { label: "]", keys: ["]", "}"] },
  Backslash: { label: "\\", keys: ["\\", "|"] },
  Semicolon: { label: ";", keys: [";", ":"] },
  Quote: { label: "'", keys: ["'", '"'] },
  Comma: { label: ",", keys: [",", "<"] },
  Period: { label: ".", keys: [".", ">"] },
  Slash: { label: "/", keys: ["/", "?"] },
  Space: { label: "Space", keys: [" "] },
  Enter: { label: "Enter", keys: ["Enter"] },
  Backspace: { label: "Backspace", keys: ["Backspace"] },
  ArrowUp: { label: "↑", keys: ["ArrowUp"] },
  ArrowDown: { label: "↓", keys: ["ArrowDown"] },
  ArrowLeft: { label: "←", keys: ["ArrowLeft"] },
  ArrowRight: { label: "→", keys: ["ArrowRight"] },
};

const KEY_TO_CODE = new Map<string, string>();
for (const [code, entry] of Object.entries(PUNCTUATION_CODE_LABELS)) {
  for (const key of entry.keys) {
    if (!KEY_TO_CODE.has(key)) KEY_TO_CODE.set(key, code);
  }
}

function isSupportedCode(code: string): boolean {
  if (/^Key[A-Z]$/.test(code)) return true;
  if (/^Digit[0-9]$/.test(code)) return true;
  if (/^F(?:[1-9]|1[0-2])$/.test(code)) return true;
  return Object.hasOwn(PUNCTUATION_CODE_LABELS, code);
}

function codeLabel(code: string, apple: boolean): string {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^F(?:[1-9]|1[0-2])$/.test(code)) return code;
  if (code === "Backspace") return apple ? "⌫" : "Backspace";
  if (code === "Enter") return apple ? "↵" : "Enter";
  return PUNCTUATION_CODE_LABELS[code]?.label ?? code;
}

function inferCodeFromKey(key: string): string | null {
  if (/^[a-zA-Z]$/.test(key)) return `Key${key.toUpperCase()}`;
  if (/^[0-9]$/.test(key)) return `Digit${key}`;
  if (/^F(?:[1-9]|1[0-2])$/.test(key)) return key;
  return KEY_TO_CODE.get(key) ?? null;
}

function matchesCodeOrFallbackKey(
  event: Pick<KeyboardEvent, "code" | "key">,
  code: string,
): boolean {
  if (event.code) return event.code === code;
  if (!event.key) return false;
  if (/^Key[A-Z]$/.test(code)) return event.key.toUpperCase() === code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return event.key === code.slice(5);
  if (/^F(?:[1-9]|1[0-2])$/.test(code)) return event.key === code;
  return PUNCTUATION_CODE_LABELS[code]?.keys.includes(event.key) ?? false;
}

export function isDefaultShortcutBinding(binding: AttentionShortcutBinding): boolean {
  return (
    binding.code === DEFAULT_NEXT_ATTENTION_SHORTCUT.code &&
    binding.ctrl === DEFAULT_NEXT_ATTENTION_SHORTCUT.ctrl &&
    binding.meta === DEFAULT_NEXT_ATTENTION_SHORTCUT.meta &&
    binding.alt === DEFAULT_NEXT_ATTENTION_SHORTCUT.alt &&
    binding.shift === DEFAULT_NEXT_ATTENTION_SHORTCUT.shift
  );
}

export function serializeShortcutBinding(binding: AttentionShortcutBinding): string | null {
  if (isDefaultShortcutBinding(binding)) return null;
  const parts: string[] = [];
  if (binding.ctrl) parts.push("Ctrl");
  if (binding.alt) parts.push("Alt");
  if (binding.shift) parts.push("Shift");
  if (binding.meta) parts.push("Meta");
  parts.push(binding.code);
  return parts.join("+");
}

export function parseShortcutBinding(raw: string | null | undefined): AttentionShortcutBinding {
  if (!raw) return DEFAULT_NEXT_ATTENTION_SHORTCUT;
  const parts = raw
    .split("+")
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length < 2) return DEFAULT_NEXT_ATTENTION_SHORTCUT;
  const code = parts[parts.length - 1] ?? "";
  if (!isSupportedCode(code)) return DEFAULT_NEXT_ATTENTION_SHORTCUT;

  let ctrl = false;
  let meta = false;
  let alt = false;
  let shift = false;
  for (const mod of parts.slice(0, -1)) {
    if (mod === "Ctrl") ctrl = true;
    else if (mod === "Meta") meta = true;
    else if (mod === "Alt") alt = true;
    else if (mod === "Shift") shift = true;
    else return DEFAULT_NEXT_ATTENTION_SHORTCUT;
  }
  if (!ctrl && !meta && !alt) return DEFAULT_NEXT_ATTENTION_SHORTCUT;
  return { code, ctrl, meta, alt, shift };
}

export function shortcutBindingFromEvent(
  event: Pick<
    KeyboardEvent,
    "code" | "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "isComposing" | "keyCode"
  >,
): AttentionShortcutBinding | null {
  if (event.isComposing || event.keyCode === 229) return null;
  if (!event.ctrlKey && !event.metaKey && !event.altKey) return null;
  const code = event.code && isSupportedCode(event.code) ? event.code : inferCodeFromKey(event.key);
  if (!code || !isSupportedCode(code)) return null;
  return {
    code,
    ctrl: event.ctrlKey,
    meta: event.metaKey,
    alt: event.altKey,
    shift: event.shiftKey,
  };
}

export function matchesShortcutBinding(
  event: Pick<
    KeyboardEvent,
    | "code"
    | "key"
    | "ctrlKey"
    | "metaKey"
    | "altKey"
    | "shiftKey"
    | "repeat"
    | "isComposing"
    | "keyCode"
  >,
  binding: AttentionShortcutBinding,
): boolean {
  if (event.repeat || !event.key || event.isComposing || event.keyCode === 229) return false;
  if (
    event.ctrlKey !== binding.ctrl ||
    event.metaKey !== binding.meta ||
    event.altKey !== binding.alt ||
    event.shiftKey !== binding.shift
  ) {
    return false;
  }
  return matchesCodeOrFallbackKey(event, binding.code);
}

export function shortcutBindingKeys(binding: AttentionShortcutBinding, apple: boolean): string[] {
  const keys: string[] = [];
  if (apple) {
    if (binding.ctrl) keys.push("⌃");
    if (binding.alt) keys.push("⌥");
    if (binding.shift) keys.push("⇧");
    if (binding.meta) keys.push("⌘");
  } else {
    if (binding.ctrl) keys.push("Ctrl");
    if (binding.alt) keys.push("Alt");
    if (binding.shift) keys.push("Shift");
    if (binding.meta) keys.push("Meta");
  }
  keys.push(codeLabel(binding.code, apple));
  return keys;
}

export const nextAttentionShortcutPreference = createStoredPreference<AttentionShortcutBinding>({
  key: NEXT_ATTENTION_SHORTCUT_STORAGE_KEY,
  parse: parseShortcutBinding,
  serialize: serializeShortcutBinding,
});
