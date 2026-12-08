import type { AddVpnProfilesResult, VpnProfileInfo } from "@rakazo/contracts";
import { Button, Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@rakazo/ui-web";
import { Trash2 } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { useSave } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";
import { playVpnSound, primeVpnAudio } from "../../lib/vpn-sounds";
import type { ComputerVpnController } from "../../pages/shell/use-computer-vpn";
import { ConfirmDialog } from "../ConfirmDialog";
import { CountryFlag } from "../CountryFlag";
import { Notice } from "../Notice";
import { SettingsGroup } from "../settings/SettingsRows";
import { OpsecWarningList } from "./OpsecWarningNotice";
import { useVpnTest } from "./use-vpn-test";
import { useVpnSetupAction, VpnSetupGuide } from "./VpnSetupGuide";
import { VpnTestReadout } from "./VpnTestReadout";
import { vpnProfileLabel } from "./vpn-labels";
import { duplicateProfileIps } from "./vpn-opsec";
import { botsByVpnProfile, sortVpnProfiles } from "./vpn-upload";
import { VpnFileHelp, VpnUploadButton, VpnUploadSummary } from "./vpn-upload-controls";

/** Settings › VPN: the Space's WireGuard files, uploaded in bulk and tested singly or all at once. */
export function VpnSettingsPanel({
  vpn,
  botNames,
}: {
  vpn: ComputerVpnController;
  botNames: ReadonlyMap<string, string>;
}) {
  const [lastUpload, setLastUpload] = useState<AddVpnProfilesResult | null>(null);
  // Test all tracks a snapshot of profile IDs so removing a profile mid-batch cannot stall the queue.
  const [testAll, setTestAll] = useState<{ ids: string[]; index: number; step: number } | null>(
    null,
  );
  const failures = useRef(0);
  const overview = vpn.overview;
  const profiles = useMemo(() => sortVpnProfiles(overview?.profiles ?? []), [overview?.profiles]);
  const profileIds = useMemo(() => new Set(profiles.map((p) => p.id)), [profiles]);
  const activeTestId = useMemo(() => {
    if (!testAll) return null;
    for (let i = testAll.index; i < testAll.ids.length; i += 1) {
      const candidate = testAll.ids[i];
      if (candidate && profileIds.has(candidate)) return candidate;
    }
    return null;
  }, [testAll, profileIds]);
  const users = useMemo(
    () => botsByVpnProfile(overview?.bots ?? {}, botNames),
    [overview?.bots, botNames],
  );
  const justAdded = useMemo(
    () => new Set(lastUpload?.added.map((profile) => profile.id) ?? []),
    [lastUpload],
  );

  const duplicateIps = useMemo(() => duplicateProfileIps(overview), [overview]);
  const setupSave = useVpnSetupAction(vpn);

  if (!overview) {
    if (vpn.loadError) {
      return (
        <div className="space-y-3" data-testid="vpn-settings-error">
          <Notice tone="warning">{vpn.loadError}</Notice>
          <Button variant="secondary" size="sm" onClick={() => void vpn.refreshVpn()}>
            Retry
          </Button>
        </div>
      );
    }
    return (
      <div className="px-1 py-4 text-body-sm text-muted-foreground" data-testid="vpn-loading">
        Checking VPN setup...
      </div>
    );
  }
  if (!overview.supported) {
    return <VpnSetupGuide vpn={vpn} overview={overview} />;
  }

  const actions = (
    <div className="flex flex-wrap justify-end gap-2">
      {profiles.length > 1 ? (
        <Button
          variant="secondary"
          size="sm"
          disabled={activeTestId !== null}
          onClick={() => {
            primeVpnAudio();
            failures.current = 0;
            setTestAll((now) => ({
              ids: profiles.map((p) => p.id),
              index: 0,
              step: (now?.step ?? 0) + 1,
            }));
          }}
        >
          {activeTestId && testAll
            ? `Testing ${Math.min(testAll.index + 1, testAll.ids.length)} of ${testAll.ids.length}`
            : "Test all"}
        </Button>
      ) : null}
      <VpnUploadButton
        label="Upload files"
        onUploaded={(result) => {
          setLastUpload(result);
          void vpn.refreshVpn();
        }}
      />
    </div>
  );

  return (
    <div className="space-y-4" data-testid="vpn-settings">
      {!overview.killSwitchAvailable && overview.setup?.canAutoInstall ? (
        <Notice tone="warning">
          <span className="flex flex-wrap items-center justify-between gap-2">
            <span>
              Kill Switch needs restricted computer egress and public DNS to block leaks when a VPN
              drops.
            </span>
            {overview.setup.canManageSetup !== false ? (
              <Button
                variant="secondary"
                size="sm"
                disabled={setupSave.pending}
                onClick={() => setupSave.run(undefined)}
              >
                {setupSave.pending ? "Enabling..." : "Enable Kill Switch"}
              </Button>
            ) : null}
          </span>
        </Notice>
      ) : null}
      {vpn.opsec?.length ? (
        <OpsecWarningList
          warnings={vpn.opsec}
          onDismiss={vpn.dismissOpsecWarning}
          onDismissAll={vpn.dismissAllOpsecWarnings}
          minForDismissAll={1}
          showCountLabel
          testId="vpn-opsec-warnings"
          dismissAllTestId="vpn-dismiss-all-warnings"
        />
      ) : null}
      <SettingsGroup
        title={profiles.length ? `WireGuard files (${profiles.length})` : "WireGuard files"}
        action={actions}
      >
        {profiles.length === 0 ? (
          <Empty className="py-8">
            <EmptyHeader>
              <EmptyTitle>No VPN files yet</EmptyTitle>
              <EmptyDescription>
                Upload your WireGuard file to connect bots through a VPN. You can pick several files
                at once.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          profiles.map((profile) => (
            <VpnProfileRow
              key={profile.id}
              profile={profile}
              usedBy={users.get(profile.id) ?? []}
              sharedIp={Boolean(profile.exitIp && duplicateIps.has(profile.exitIp))}
              testNow={justAdded.has(profile.id)}
              turn={activeTestId === profile.id && testAll ? testAll.step : 0}
              onChanged={() => {
                if (!activeTestId) void vpn.refreshVpn();
              }}
              onSettled={(connected) => {
                if (!testAll || activeTestId !== profile.id) return;
                if (!connected) failures.current += 1;
                const currentIdx = testAll.ids.indexOf(profile.id);
                let nextIndex = (currentIdx === -1 ? testAll.index : currentIdx) + 1;
                while (nextIndex < testAll.ids.length && !profileIds.has(testAll.ids[nextIndex]!)) {
                  nextIndex += 1;
                }
                if (nextIndex < testAll.ids.length) {
                  setTestAll({ ids: testAll.ids, index: nextIndex, step: testAll.step });
                  return;
                }
                setTestAll(null);
                playVpnSound(failures.current ? "test-fail" : "test-ok");
                void vpn.refreshVpn();
              }}
            />
          ))
        )}
      </SettingsGroup>
      {lastUpload ? <VpnUploadSummary result={lastUpload} /> : null}
      <div className="px-4">
        <VpnFileHelp defaultOpen={profiles.length === 0} />
      </div>
    </div>
  );
}

function VpnProfileRow({
  profile,
  usedBy,
  sharedIp,
  testNow,
  turn,
  onChanged,
  onSettled,
}: {
  profile: VpnProfileInfo;
  usedBy: string[];
  sharedIp: boolean;
  testNow: boolean;
  turn: number;
  onChanged: () => void;
  onSettled: (connected: boolean) => void;
}) {
  const test = useVpnTest(profile.id, onChanged, { testNow, turn, onSettled });
  const ip = test.result?.exitIp ?? profile.exitIp ?? profile.serverIp ?? null;
  const [confirming, setConfirming] = useState(false);
  const remove = useSave({
    save: (id: string, rpc) => rpc.computer.removeVpnProfile({ id }),
    onSaved: () => {
      setConfirming(false);
      onChanged();
    },
  });
  const label = vpnProfileLabel(profile);

  return (
    <div className="px-4 py-3" data-testid="vpn-profile-row">
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 items-center gap-3">
          <CountryFlag code={profile.countryCode} />
          <div className="min-w-0">
            <p className="truncate text-body text-foreground">{label}</p>
            <p className="flex min-w-0 flex-wrap gap-x-3 text-body-sm text-muted-foreground">
              {profile.name !== label ? <span className="truncate">{profile.name}</span> : null}
              <span className="truncate">
                {usedBy.length ? `Used by ${usedBy.join(", ")}` : "Not used by any bot"}
              </span>
              {profile.shared ? <span>Added on the server</span> : null}
              {ip ? (
                <span
                  className={sharedIp ? "text-warning tabular-nums" : "tabular-nums"}
                  title={
                    sharedIp
                      ? "Another VPN file comes out at this same IP address."
                      : test.result?.exitIp || profile.exitIp
                        ? "Exit IP"
                        : "VPN server IP"
                  }
                >
                  {sharedIp ? `${ip} (shared)` : ip}
                </span>
              ) : null}
            </p>
          </div>
        </div>
        <div className="ms-auto flex flex-wrap items-center justify-end gap-2">
          <VpnTestReadout test={test} className="justify-end" />
          <Button variant="secondary" size="sm" disabled={test.pending} onClick={test.run}>
            Test
          </Button>
          {profile.shared ? null : (
            <Button
              variant="ghost"
              size="icon"
              aria-label={`Remove ${label}`}
              title="Remove"
              className="text-muted-foreground hover:text-destructive active:text-destructive"
              onClick={() => setConfirming(true)}
            >
              <Trash2 />
            </Button>
          )}
        </div>
      </div>
      {confirming ? (
        <ConfirmDialog
          onCancel={() => {
            setConfirming(false);
            remove.reset();
          }}
          title={`Remove ${label}?`}
          description={
            usedBy.length
              ? `${usedBy.join(", ")} must get another VPN first.`
              : "Its WireGuard file is deleted from this server."
          }
          error={remove.error ? errorText(remove.error, "Could not remove it. Try again.") : null}
          confirmLabel="Remove"
          busy={remove.pending}
          onConfirm={() => remove.run(profile.id)}
        />
      ) : null}
    </div>
  );
}
