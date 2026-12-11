import type { ComponentProps } from "react";
import { Suspense } from "react";
import { GlobalVpnSwitchPrompts } from "../../components/vpn/VpnSwitchPromptBanner";
import { ComputerOverlay } from "./computers/computer-overlay";
import { TeamComputerVpnChoice } from "./computers/team-computer-vpn-choice";
import { FleetOverlays } from "./fleet/FleetShellHost";
import { KeyboardShortcutsDialog } from "./keyboard-shortcuts-dialog";
import { ShellDialogs } from "./shell-dialogs";
import { AppOverlays, SettingsOverlays } from "./shell-overlays";
import { BulkDialogsHost } from "./sidebar/bulk-bot-dialogs";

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
  teamVpnChoiceProps: ComponentProps<typeof TeamComputerVpnChoice>;
  bulkDialogsProps: ComponentProps<typeof BulkDialogsHost>;
  shortcutsProps: ComponentProps<typeof KeyboardShortcutsDialog>;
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
      <TeamComputerVpnChoice {...teamVpnChoiceProps} />
      <BulkDialogsHost {...bulkDialogsProps} />
      <KeyboardShortcutsDialog {...shortcutsProps} />

      {computerOverlayProps ? <ComputerOverlay {...computerOverlayProps} /> : null}
    </>
  );
}
