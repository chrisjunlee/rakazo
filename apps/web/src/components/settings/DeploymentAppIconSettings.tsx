import { Trans, useLingui } from "@lingui/react/macro";
import type { AppIcon } from "@rakazo/contracts";
import { APP_ICONS, appIconForHost, isAppIcon } from "@rakazo/contracts";
import { appIconLabel } from "@rakazo/i18n/app-icon";
import { Button, ToggleGroup, ToggleGroupItem, toast } from "@rakazo/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId } from "react";
import { useSave } from "../../lib/query/query";
import { rpc } from "../../lib/query/rpc";
import { SettingsRow } from "../settings/SettingsRows";

const APP_ICON_KEY = ["deployment", "appIcon"] as const;

/**
 * The icon every install of this server wears. An instance that never chose one derives it from
 * the address it is served from, so two Rakazo installations already differ before anyone looks.
 */
export function DeploymentAppIconSettings() {
  const { t } = useLingui();
  const labelId = useId();
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: APP_ICON_KEY,
    queryFn: () => rpc.appIcon.get(),
  });
  const change = useSave({
    save: (icon: AppIcon | null) => rpc.appIcon.set({ icon }),
    onSaved: (saved) => {
      queryClient.setQueryData(APP_ICON_KEY, saved);
      toast.success(t`Saved. Installed copies keep their icon until the shortcut is recreated.`);
    },
    failed: t`Couldn't change the server's app icon`,
  });
  const saved = data?.saved ?? null;
  const derived = appIconForHost(window.location.hostname);
  const shown = change.pending ? change.input : saved;

  return (
    <SettingsRow
      label={
        <span id={labelId}>
          <Trans>App icon</Trans>
        </span>
      }
      description={
        saved ? (
          <Trans>
            Every new install from this address wears this icon. One already installed keeps the
            icon it was created with: delete the shortcut and create it again to see the change.
          </Trans>
        ) : (
          <Trans>
            Automatic: this address installs as {appIconLabel(derived)}. Two RockHyraxo instances on
            different addresses already differ, and choosing one here applies to every new install.
          </Trans>
        )
      }
      control={
        <div className="flex flex-col items-end gap-2">
          <ToggleGroup
            aria-labelledby={labelId}
            data-testid="deployment-app-icon-select"
            disabled={!data || change.pending}
            value={shown ? [shown] : []}
            onValueChange={([next]) => {
              if (isAppIcon(next) && next !== saved) change.run(next);
            }}
            spacing={1}
            className="grid grid-cols-6"
          >
            {APP_ICONS.map((option) => (
              <ToggleGroupItem
                key={option}
                value={option}
                aria-label={appIconLabel(option)}
                className="h-auto rounded-xl p-0.5 aria-pressed:bg-transparent aria-pressed:ring-2 aria-pressed:ring-primary"
              >
                <img
                  src={`/app-icons/${option}.webp`}
                  alt=""
                  width={40}
                  height={40}
                  className="rounded-[22%]"
                />
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          {saved ? (
            <Button
              variant="ghost"
              size="sm"
              disabled={change.pending}
              onClick={() => change.run(null)}
            >
              <Trans>Automatic</Trans>
            </Button>
          ) : null}
        </div>
      }
    />
  );
}
