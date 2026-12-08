import type { ComputerVpnOverview, VpnSetupStatus } from "@rakazo/contracts";
import { Button, SectionHeading, toast } from "@rakazo/ui-web";
import { CircleAlert, CircleCheck, Loader2, RefreshCw } from "lucide-react";
import { useSave } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";
import type { ComputerVpnController } from "../../pages/shell/use-computer-vpn";
import { Notice } from "../Notice";
import { SettingsCard, SettingsGroup } from "../settings/SettingsRows";
import { VpnFileHelp } from "./vpn-upload-controls";

export function useVpnSetupAction(vpn: ComputerVpnController) {
  return useSave({
    save: async (_: undefined, rpc) => (vpn.setupVpn ? vpn.setupVpn() : rpc.computer.setupVpn()),
    onSaved: (next) => {
      if (next) vpn.applyOverview?.(next);
      else void vpn.refreshVpn();
      toast.success("VPN manager is ready.");
    },
    failed: "Could not enable VPN support.",
  });
}

function defaultSetupStatus(overview: ComputerVpnOverview): VpnSetupStatus {
  return (
    overview.setup ?? {
      dockerComputers: false,
      supervisorReachable: false,
      restrictedEgress: false,
      dnsConfigured: overview.killSwitchAvailable,
      vpnManagerRunning: overview.supported,
      canAutoInstall: false,
      reason: "Ask the person who runs this server to set up the VPN manager.",
    }
  );
}

function RequirementRow({
  label,
  ready,
  detail,
}: {
  label: string;
  ready: boolean;
  detail: string;
}) {
  return (
    <div className="flex items-start gap-3 px-4 py-3">
      {ready ? (
        <CircleCheck
          aria-hidden
          className="mt-0.5 size-4 shrink-0 text-success"
          strokeWidth={1.75}
        />
      ) : (
        <CircleAlert
          aria-hidden
          className="mt-0.5 size-4 shrink-0 text-warning"
          strokeWidth={1.75}
        />
      )}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-body font-medium text-foreground">{label}</p>
          <span
            className={
              ready
                ? "text-caption font-medium text-success"
                : "text-caption font-medium text-warning"
            }
          >
            {ready ? "Ready" : "Needs setup"}
          </span>
        </div>
        <p className="mt-0.5 text-body-sm text-muted-foreground">{detail}</p>
      </div>
    </div>
  );
}

/** Guided setup shown in Settings > VPN when host prerequisites are missing. */
export function VpnSetupGuide({
  vpn,
  overview,
}: {
  vpn: ComputerVpnController;
  overview: ComputerVpnOverview;
}) {
  const setup = defaultSetupStatus(overview);
  const setupSave = useVpnSetupAction(vpn);
  const dockerReady = setup.dockerComputers && setup.supervisorReachable;
  const networkReady = setup.restrictedEgress && setup.dnsConfigured;
  const canClickInstall = Boolean(setup.canAutoInstall && setup.canManageSetup !== false);

  return (
    <div className="space-y-4" data-testid="vpn-setup-guide">
      <SettingsCard className="space-y-3">
        <div>
          <SectionHeading variant="heading">Set up per-bot VPNs</SectionHeading>
          <p className="mt-1 text-body-sm text-muted-foreground">
            Route each bot&apos;s computer through its own WireGuard tunnel and lock its internet
            with a Kill Switch so it never falls back to your server&apos;s IP.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canClickInstall ? (
            <Button
              size="sm"
              disabled={setupSave.pending}
              data-testid="vpn-setup-install"
              onClick={() => setupSave.run(undefined)}
            >
              {setupSave.pending ? (
                <>
                  <Loader2 aria-hidden className="size-3.5 animate-spin" />
                  Installing VPN support...
                </>
              ) : (
                "Install & Enable VPNs"
              )}
            </Button>
          ) : null}
          <Button
            variant="secondary"
            size="sm"
            disabled={setupSave.pending}
            onClick={() => void vpn.refreshVpn()}
          >
            <RefreshCw aria-hidden className="size-3.5" />
            Re-check
          </Button>
        </div>

        {setupSave.error ? (
          <Notice tone="error">
            {errorText(setupSave.error, "Could not enable VPN support.")}
          </Notice>
        ) : null}

        {!setup.canAutoInstall && setup.reason ? (
          <Notice tone="warning">{setup.reason}</Notice>
        ) : setup.canAutoInstall && setup.canManageSetup === false ? (
          <Notice tone="warning">
            Only a server admin can run the VPN setup check. Ask your server admin to click{" "}
            <strong>Install &amp; Enable VPNs</strong> here.
          </Notice>
        ) : null}
      </SettingsCard>

      <SettingsGroup title="Server requirements">
        <RequirementRow
          label="Docker bot computers"
          ready={dockerReady}
          detail={
            dockerReady
              ? "Docker supervisor is connected."
              : setup.dockerComputers
                ? "The Docker supervisor is not reachable from the API."
                : "Requires Docker bot computers (SANDBOX_PROVIDER=docker)."
          }
        />
        <RequirementRow
          label="Restricted network &amp; Kill Switch DNS"
          ready={networkReady}
          detail={
            networkReady
              ? "Host firewall rules and public computer DNS are active."
              : !setup.restrictedEgress
                ? "Installs host firewall rules (DOCKER-USER / INPUT) so bot bridges stay isolated."
                : "Configures public DNS (1.1.1.1, 1.0.0.1) so the Kill Switch can block leaks."
          }
        />
        <RequirementRow
          label="VPN manager service"
          ready={setup.vpnManagerRunning}
          detail={
            setup.vpnManagerRunning
              ? "VPN manager socket (/var/run/rakazo-vpn/vpn.sock) is ready."
              : "Runs the WireGuard manager container and exposes /var/run/rakazo-vpn/vpn.sock."
          }
        />
      </SettingsGroup>

      <details className="rounded-xl border border-border px-4 py-3 text-body-sm">
        <summary className="cursor-pointer font-medium text-foreground">
          Manual server setup (Linux Docker hosts)
        </summary>
        <div className="mt-3 space-y-2 text-muted-foreground">
          <p>1. Apply host firewall rules and set restricted egress + DNS in your server `.env`:</p>
          <pre className="overflow-x-auto rounded-md bg-muted px-3 py-2 text-caption text-foreground">
            {`sudo bash infra/compose/restrict-computer-egress.sh
# In .env:
SANDBOX_COMPUTER_EGRESS=restricted
SANDBOX_COMPUTER_DNS=1.1.1.1,1.0.0.1`}
          </pre>
          <p>2. Start the VPN manager container alongside the supervisor:</p>
          <pre className="overflow-x-auto rounded-md bg-muted px-3 py-2 text-caption text-foreground">
            {`docker compose --profile vpn up -d --build vpn supervisor`}
          </pre>
        </div>
      </details>

      <div className="px-1">
        <VpnFileHelp />
      </div>
    </div>
  );
}
