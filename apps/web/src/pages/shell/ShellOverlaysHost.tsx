import type { ComponentProps } from "react";
import { Suspense } from "react";
import { lazyOverlay } from "../../components/ErrorBoundary";
import { GlobalVpnSwitchPrompts } from "../../components/vpn/VpnSwitchPromptBanner";
import type { TeamComputerVpnChoice as TeamComputerVpnChoiceComponent } from "./computers/team-computer-vpn-choice";
import { FleetOverlays } from "./fleet/FleetShellHost";
import { KeyboardShortcuts, ShellDialogs } from "./shell-dialogs";
import { AppOverlays, ComputerOverlay, SettingsOverlays } from "./shell-overlays";
import type { BulkDialogsHost as BulkDialogsHostComponent } from "./sidebar/bulk-bot-dialogs";

const LazyTeamComputerVpnChoice = lazyOverlay(() =>
  import("./computers/team-computer-vpn-choice").then((module) => module.TeamComputerVpnChoice),
);
const LazyBulkDialogsHost = lazyOverlay(() =>
  import("./sidebar/bulk-bot-dialogs").then((module) => module.BulkDialogsHost),
);

export function ShellOverlaysHost({
  dialogsProps,
  appOverlaysProps,
  settingsOverlaysProps,
  fleetOverlaysProps,
  vpnPromptsProps,
  teamVpnChoiceProps,
  bulkDialogsProps,
  shortcutsProps,
  computerOverlayProps,
}: {
  dialogsProps: ComponentProps<typeof ShellDialogs>;
  appOverlaysProps: ComponentProps<typeof AppOverlays>;
  settingsOverlaysProps: ComponentProps<typeof SettingsOverlays>;
  fleetOverlaysProps: ComponentProps<typeof FleetOverlays>;
  vpnPromptsProps: ComponentProps<typeof GlobalVpnSwitchPrompts>;
  teamVpnChoiceProps: ComponentProps<typeof TeamComputerVpnChoiceComponent>;
  bulkDialogsProps: ComponentProps<typeof BulkDialogsHostComponent>;
  shortcutsProps: ComponentProps<typeof KeyboardShortcuts>;
  computerOverlayProps: ComponentProps<typeof ComputerOverlay> | null;
}) {
  return (
    <>
      <Suspense fallback={null}>
        <ShellDialogs {...dialogsProps} />
        <AppOverlays {...appOverlaysProps} />
      </Suspense>

      <Suspense fallback={null}>
        <SettingsOverlays {...settingsOverlaysProps} />
      </Suspense>

      <FleetOverlays {...fleetOverlaysProps} />
      <GlobalVpnSwitchPrompts {...vpnPromptsProps} />
      <Suspense fallback={null}>
        {teamVpnChoiceProps.choice ? <LazyTeamComputerVpnChoice {...teamVpnChoiceProps} /> : null}
        {bulkDialogsProps.dialog ? <LazyBulkDialogsHost {...bulkDialogsProps} /> : null}
      </Suspense>
      <KeyboardShortcuts {...shortcutsProps} />

      {computerOverlayProps ? <ComputerOverlay {...computerOverlayProps} /> : null}
    </>
  );
}
