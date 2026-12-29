import { Trans, useLingui } from "@lingui/react/macro";
import { Button, Kbd, KbdGroup } from "@rakazo/ui-web";
import { useState } from "react";
import {
  DEFAULT_NEXT_ATTENTION_SHORTCUT,
  isDefaultShortcutBinding,
  nextAttentionShortcutPreference,
  shortcutBindingFromEvent,
  shortcutBindingKeys,
} from "../../lib/preferences/attention-shortcut-pref";
import { isApplePlatform } from "../../pages/shell/shell-shortcuts";

export function AttentionShortcutControl({ apple = isApplePlatform() }: { apple?: boolean }) {
  const { t } = useLingui();
  const binding = nextAttentionShortcutPreference.use();
  const [recording, setRecording] = useState(false);
  const keys = shortcutBindingKeys(binding, apple);
  const isDefault = isDefaultShortcutBinding(binding);

  return (
    <div className="flex shrink-0 items-center gap-2">
      <KbdGroup dir="ltr" aria-hidden={recording} data-testid="next-attention-shortcut-keys">
        {recording ? <Kbd>{t`Press keys…`}</Kbd> : keys.map((key) => <Kbd key={key}>{key}</Kbd>)}
      </KbdGroup>
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-label={recording ? t`Press the new shortcut, or Esc to cancel` : undefined}
        onBlur={() => setRecording(false)}
        onClick={() => setRecording((on) => !on)}
        onKeyDown={(event) => {
          if (!recording || event.key === "Tab") return;
          event.preventDefault();
          event.stopPropagation();
          if (event.key === "Escape") {
            setRecording(false);
            return;
          }
          const next = shortcutBindingFromEvent(event.nativeEvent);
          if (!next) return;
          nextAttentionShortcutPreference.set(next);
          setRecording(false);
        }}
        data-testid="next-attention-shortcut-change"
      >
        {recording ? <Trans>Cancel</Trans> : <Trans>Change</Trans>}
      </Button>
      {!recording && !isDefault ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => nextAttentionShortcutPreference.set(DEFAULT_NEXT_ATTENTION_SHORTCUT)}
          data-testid="next-attention-shortcut-reset"
        >
          <Trans>Reset</Trans>
        </Button>
      ) : null}
    </div>
  );
}
