import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { emojiAvatarValue, isSingleEmoji, parseEmojiAvatar } from "@rakazo/contracts";
import { botLookState } from "@rakazo/core";
import { Input } from "@rakazo/ui-web";
import { useState } from "react";

/** A short set the studio can show without loading the whole emoji catalog. */
const AVATAR_EMOJIS = [
  "😀",
  "😎",
  "🤓",
  "🤩",
  "🥳",
  "🤔",
  "😴",
  "🤠",
  "🐧",
  "🦊",
  "🐻",
  "🐼",
  "🐸",
  "🦄",
  "🐙",
  "🐢",
  "🌸",
  "🌙",
  "⭐",
  "🔥",
  "🌈",
  "⚡",
  "🍀",
  "🌊",
  "🍕",
  "🍣",
  "🍩",
  "☕",
  "🚀",
  "💻",
  "📚",
  "🎧",
  "🎨",
  "💡",
  "🤖",
  "👾",
  "💜",
  "💬",
] as const;

export function AvatarEmojiPicker({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const current = parseEmojiAvatar(value);
  const color = current?.color ?? botLookState(value).color;
  const [draft, setDraft] = useState(current?.emoji ?? "");

  function apply(emoji: string) {
    if (!isSingleEmoji(emoji)) return;
    setDraft(emoji);
    onChange(emojiAvatarValue(color, emoji));
  }

  return (
    <div className="space-y-3" data-testid="avatar-studio-emoji-tab">
      <Input
        aria-label={t`Emoji`}
        placeholder={t`Paste an emoji`}
        spellCheck={false}
        value={draft}
        onChange={(event) => {
          const next = event.target.value.trim();
          setDraft(next);
          apply(next);
        }}
      />
      <div className="grid grid-cols-8 gap-1">
        {AVATAR_EMOJIS.map((emoji) => (
          <button
            key={emoji}
            type="button"
            aria-label={t`Emoji ${emoji}`}
            aria-pressed={current?.emoji === emoji}
            className="grid aspect-square place-items-center rounded-lg text-body hover:bg-accent aria-pressed:bg-secondary aria-pressed:ring-1 aria-pressed:ring-foreground"
            onClick={() => apply(emoji)}
          >
            {emoji}
          </button>
        ))}
      </div>
      <p className="text-caption text-muted-foreground">
        <Trans>The emoji replaces the bot picture. Reset restores the color.</Trans>
      </p>
    </div>
  );
}
