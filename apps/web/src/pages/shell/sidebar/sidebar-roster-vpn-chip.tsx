import type { ComponentProps } from "react";
import { ComputerVpnFlagChip, ComputerVpnPopover } from "../computer-vpn-control";
import type { ComputerVpnController } from "../use-computer-vpn";

export function SidebarRosterVpnChip({
  botId,
  botName,
  botVpn,
  vpn,
  compactOffset,
}: {
  botId: string;
  botName: string;
  botVpn: ComponentProps<typeof ComputerVpnFlagChip>["botVpn"];
  vpn: ComputerVpnController;
  compactOffset: boolean;
}) {
  return (
    <ComputerVpnPopover
      botId={botId}
      botName={botName}
      vpn={vpn}
      side="right"
      align="start"
      trigger={
        <button
          type="button"
          aria-label={`VPN for ${botName}`}
          onClick={(event) => event.stopPropagation()}
          className={`absolute z-10 opacity-90 transition-opacity hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
            compactOffset
              ? "bottom-0.5 end-0.5 rounded-full bg-sidebar"
              : "end-2 top-1/2 -translate-y-1/2 rounded-full"
          }`}
        >
          <ComputerVpnFlagChip botVpn={botVpn} overview={vpn.overview} compact />
          {vpn.opsec?.some(
            (warning) => warning.kind !== "leak" && warning.botIds.includes(botId),
          ) ? (
            <span
              data-testid="roster-opsec-warning"
              title="Privacy warning: open to see it"
              className="absolute -start-0.5 -top-0.5 size-2 rounded-[1px] bg-amber-400 ring-1 ring-sidebar"
            />
          ) : null}
        </button>
      }
    />
  );
}
