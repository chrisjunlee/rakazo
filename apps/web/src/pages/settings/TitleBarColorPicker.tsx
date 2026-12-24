import { Trans, useLingui } from "@lingui/react/macro";
import { Button, Input } from "@rakazo/ui-web";
import { useEffect, useId, useState } from "react";
import { SettingsRow } from "../../components/settings/SettingsRows";
import {
  normalizeTitleBarColor,
  TITLE_BAR_COLOR_PRESETS,
  titleBarColorPreference,
} from "../../lib/preferences/title-bar-color";

export function TitleBarColorPicker() {
  const { t } = useLingui();
  const labelId = useId();
  const selected = titleBarColorPreference.use();
  const [hex, setHex] = useState(selected ?? "");

  useEffect(() => {
    setHex(selected ?? "");
  }, [selected]);

  const draft = normalizeTitleBarColor(hex);

  return (
    <SettingsRow
      label={
        <span id={labelId}>
          <Trans>Title bar color</Trans>
        </span>
      }
      control={
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={selected === null}
          data-testid="title-bar-color-reset"
          onClick={() => titleBarColorPreference.set(null)}
        >
          <Trans>Use theme color</Trans>
        </Button>
      }
    >
      <fieldset
        aria-labelledby={labelId}
        data-testid="title-bar-color-picker"
        className="mt-3 flex flex-wrap items-center gap-2 border-0 p-0"
      >
        {TITLE_BAR_COLOR_PRESETS.map((preset) => (
          <button
            key={preset.value}
            type="button"
            aria-pressed={selected === preset.value}
            aria-label={preset.name}
            title={preset.name}
            data-testid={`title-bar-color-preset-${preset.name.toLowerCase()}`}
            className="size-7 rounded-md ring-1 ring-foreground/15 ring-offset-1 ring-offset-background outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:ring-2 aria-pressed:ring-foreground/70"
            style={{ background: preset.value }}
            onClick={() => titleBarColorPreference.set(preset.value)}
          />
        ))}
        <form
          className="ml-auto flex items-center gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            if (draft) titleBarColorPreference.set(draft);
          }}
        >
          <Input
            aria-label={t`Custom color`}
            placeholder={t`#rrggbb`}
            spellCheck={false}
            value={hex}
            data-testid="title-bar-color-hex"
            onChange={(event) => setHex(event.target.value)}
            className="w-24 font-mono text-caption"
          />
          <Button
            type="submit"
            variant="secondary"
            size="sm"
            disabled={draft === null || draft === selected}
            data-testid="title-bar-color-apply"
          >
            <Trans>Apply</Trans>
          </Button>
        </form>
      </fieldset>
    </SettingsRow>
  );
}
