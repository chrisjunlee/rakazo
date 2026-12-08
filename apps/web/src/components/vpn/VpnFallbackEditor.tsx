import type { VpnProfileInfo } from "@rakazo/contracts";
import { moveFallbackProfile, normalizeFallbackProfiles, VPN_FALLBACK_MAX } from "@rakazo/core";
import { Button, Checkbox, Field, FieldLabel, OptionSelect } from "@rakazo/ui-web";
import { ArrowDown, ArrowUp, X } from "lucide-react";
import { useId, useMemo } from "react";
import { CountryFlag } from "../CountryFlag";
import { vpnProfileLabel } from "./vpn-labels";

const ADD_PLACEHOLDER = "__add__";

/**
 * Configures ordered backup VPN profiles and whether failover asks permission first
 * or switches automatically when the primary tunnel drops.
 */
export function VpnFallbackEditor({
  primaryProfile,
  profiles,
  fallbackProfiles,
  autoFallback,
  disabled = false,
  onChange,
}: {
  primaryProfile: string | null;
  profiles: readonly VpnProfileInfo[];
  fallbackProfiles: readonly string[];
  autoFallback: boolean;
  disabled?: boolean;
  onChange: (next: { fallbackProfiles: string[]; autoFallback: boolean }) => void;
}) {
  const autoId = useId();
  const profileById = useMemo(
    () => new Map(profiles.map((profile) => [profile.id, profile])),
    [profiles],
  );
  const current = useMemo(
    () => normalizeFallbackProfiles(primaryProfile, fallbackProfiles, new Set(profileById.keys())),
    [primaryProfile, fallbackProfiles, profileById],
  );
  const addable = useMemo(
    () => profiles.filter((p) => p.id !== primaryProfile && !current.includes(p.id)),
    [profiles, primaryProfile, current],
  );

  if (!primaryProfile) return null;

  const addOptions = [
    { value: ADD_PLACEHOLDER, label: "Add backup VPN..." },
    ...addable.map((profile) => ({
      value: profile.id,
      label: `${vpnProfileLabel(profile)}${profile.up ? "" : " (down)"}`,
      icon: (
        <CountryFlag
          code={profile.countryCode}
          className="size-auto h-3 w-4 shrink-0 rounded-[2px] ring-1 ring-white/15"
        />
      ),
    })),
  ];

  return (
    <div className="space-y-2.5" data-testid="vpn-fallback-editor">
      {current.length > 0 ? (
        <div className="space-y-1">
          {current.map((id, index) => {
            const profile = profileById.get(id);
            if (!profile) return null;
            return (
              <div
                key={id}
                className="flex items-center gap-2 rounded-lg bg-muted/40 px-2 py-1 text-body-sm"
              >
                <span className="w-4 shrink-0 text-label text-muted-foreground tabular-nums">
                  {index + 1}.
                </span>
                <CountryFlag code={profile.countryCode} />
                <span className="min-w-0 flex-1 truncate">{vpnProfileLabel(profile)}</span>
                <div className="flex shrink-0 items-center gap-0.5">
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    disabled={disabled || index === 0}
                    aria-label={`Move ${vpnProfileLabel(profile)} up`}
                    onClick={() =>
                      onChange({
                        fallbackProfiles: moveFallbackProfile(current, id, "up"),
                        autoFallback,
                      })
                    }
                  >
                    <ArrowUp className="size-3" aria-hidden="true" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    disabled={disabled || index === current.length - 1}
                    aria-label={`Move ${vpnProfileLabel(profile)} down`}
                    onClick={() =>
                      onChange({
                        fallbackProfiles: moveFallbackProfile(current, id, "down"),
                        autoFallback,
                      })
                    }
                  >
                    <ArrowDown className="size-3" aria-hidden="true" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    disabled={disabled}
                    aria-label={`Remove ${vpnProfileLabel(profile)} from backups`}
                    onClick={() =>
                      onChange({
                        fallbackProfiles: current.filter((entry) => entry !== id),
                        autoFallback,
                      })
                    }
                  >
                    <X className="size-3" aria-hidden="true" />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="text-label text-muted-foreground">
          {addable.length > 0
            ? "Pick backup VPNs to offer if the primary tunnel fails."
            : "Upload another VPN file in Settings to add a backup."}
        </p>
      )}

      {addable.length > 0 && current.length < VPN_FALLBACK_MAX ? (
        <OptionSelect
          aria-label="Add backup VPN"
          disabled={disabled}
          value={ADD_PLACEHOLDER}
          options={addOptions}
          onValueChange={(next) => {
            if (!next || next === ADD_PLACEHOLDER) return;
            onChange({
              fallbackProfiles: [...current, next],
              autoFallback,
            });
          }}
        />
      ) : null}

      <Field orientation="horizontal">
        <Checkbox
          id={autoId}
          checked={autoFallback}
          disabled={disabled || current.length === 0}
          onCheckedChange={(checked) =>
            onChange({ fallbackProfiles: current, autoFallback: checked === true })
          }
        />
        <FieldLabel htmlFor={autoId} className="font-normal text-label text-muted-foreground">
          {autoFallback
            ? "Switch automatically to the next working backup VPN"
            : "Auto-switch without asking permission first"}
        </FieldLabel>
      </Field>
    </div>
  );
}
