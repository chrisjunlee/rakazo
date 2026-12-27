import { Trans, useLingui } from "@lingui/react/macro";
import type { AccountChatPreferencesPatch, AlertCue } from "@rakazo/contracts";
import { alertCueEnabled, alertSoundsFromPreferences } from "@rakazo/contracts";
import { Button } from "@rakazo/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { SettingsGroup, SettingsSwitchRow } from "../../components/settings/SettingsRows";
import { previewRingback } from "../../lib/calls/call-pickup";
import { chatPreferencesQuery } from "../../lib/preferences/chat-preferences";
import { useQueryUserId, useSave, useSpaceQueries } from "../../lib/query/query";
import { previewCallSound, previewWaitSound } from "../../lib/sounds/file-cues";
import { previewIncomingRingtone } from "../../lib/sounds/incoming-ringtone";
import { previewLiveCue } from "../../lib/sounds/live-cues";
import type { VpnSoundKind } from "../../lib/vpn-sounds";
import { previewVpnSound } from "../../lib/vpn-sounds";

type CueRow = {
  cue: AlertCue;
  label: string;
  description?: string;
  preview?: () => void;
};

function vpnPreview(kind: VpnSoundKind): () => void {
  return () => previewVpnSound(kind);
}

export function SoundsSettings() {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const queryUserId = useQueryUserId();
  const queryClient = useQueryClient();
  const meRead = chatPreferencesQuery(queries, queryUserId);
  const { data: me, isLoading } = useQuery(meRead);
  const chatSave = useSave({
    save: async (chatPreferences: AccountChatPreferencesPatch, client) => {
      const saved = await client.preferences.update({ chatPreferences });
      queryClient.setQueryData(
        meRead.queryKey,
        (current) => current && { ...current, chatPreferences: saved.chatPreferences },
      );
    },
    stale: [meRead.queryKey],
    failed: t`Could not save`,
  });
  const pref = alertSoundsFromPreferences(me?.chatPreferences);
  const disabled = chatSave.pending || isLoading || !me?.chatPreferences;
  const rows: CueRow[] = [
    {
      cue: "notifications",
      label: t`Notifications`,
      description: t`Browser, desktop, and push alerts. Off until you turn this on. Desktop plays it when an alert needs attention.`,
    },
    { cue: "vpn-on", label: t`VPN connected`, preview: vpnPreview("vpn-on") },
    { cue: "vpn-off", label: t`VPN disconnected`, preview: vpnPreview("vpn-off") },
    { cue: "lock-on", label: t`Kill switch on`, preview: vpnPreview("lock-on") },
    { cue: "lock-off", label: t`Kill switch off`, preview: vpnPreview("lock-off") },
    { cue: "error", label: t`VPN error`, preview: vpnPreview("error") },
    { cue: "test-ok", label: t`Connection test succeeded`, preview: vpnPreview("test-ok") },
    { cue: "test-fail", label: t`Connection test failed`, preview: vpnPreview("test-fail") },
    { cue: "incoming-ring", label: t`Incoming call`, preview: previewIncomingRingtone },
    { cue: "ringback", label: t`Outgoing call`, preview: previewRingback },
    {
      cue: "live-away",
      label: t`Live voice away`,
      preview: () => previewLiveCue("live-away"),
    },
    {
      cue: "live-back",
      label: t`Live voice back`,
      preview: () => previewLiveCue("live-back"),
    },
    {
      cue: "call-sounds",
      label: t`Call sounds`,
      description: t`The start and end of a phone call, and the incoming phone ring.`,
      preview: previewCallSound,
    },
    {
      cue: "wait-sound",
      label: t`Waiting sound`,
      description: t`While the bot is working during a phone call.`,
      preview: previewWaitSound,
    },
    {
      cue: "call-greeting",
      label: t`Call greeting`,
      description: t`Speaks a greeting when a call starts.`,
    },
  ];

  function setCue(cue: AlertCue, on: boolean) {
    if (cue === "notifications") chatSave.run({ notificationSounds: on });
    else chatSave.run({ soundCues: { [cue]: on } });
  }

  return (
    <div data-testid="sounds-settings">
      <SettingsGroup title={<Trans>Sounds</Trans>}>
        <SettingsSwitchRow
          label={<Trans>Mute all sounds</Trans>}
          description={
            <Trans>
              Stops every alert. Voice notes, attachment audio and video, live call audio, and
              meeting capture keep playing.
            </Trans>
          }
          data-testid="global-mute"
          checked={pref.muted === true}
          disabled={disabled}
          onCheckedChange={(soundsMuted) => chatSave.run({ soundsMuted })}
        />
        {rows.map((row) => (
          <SettingsSwitchRow
            key={row.cue}
            label={row.label}
            description={row.description}
            data-testid={`sound-cue-${row.cue}`}
            checked={alertCueEnabled({ ...pref, muted: false }, row.cue)}
            disabled={disabled}
            onCheckedChange={(on) => setCue(row.cue, on)}
          >
            {row.preview ? (
              <Button type="button" variant="ghost" size="sm" onClick={row.preview}>
                <Trans>Preview</Trans>
              </Button>
            ) : null}
          </SettingsSwitchRow>
        ))}
      </SettingsGroup>
      <SettingsGroup title={<Trans>Still plays</Trans>}>
        <p className="px-1 py-2 text-body-sm text-muted-foreground">
          <Trans>
            Voice note playback, attachment audio and video, live call audio, and meeting capture
            are content. Mute all sounds does not silence them.
          </Trans>
        </p>
        <p className="px-1 py-2 text-body-sm text-muted-foreground">
          <Trans>
            The Web Speech dictation start tone is the browser's. Phones and the desktop app use
            server dictation, which does not play it.
          </Trans>
        </p>
      </SettingsGroup>
    </div>
  );
}
