import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useLocalSearchParams, useRouter } from "expo-router";
import {
  ActivityIndicator,
  Alert,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { NativeActionButton } from "../components/native/native-action-button";
import {
  SettingsGroup,
  SettingsRow,
  SettingsSwitch,
} from "../components/settings/settings-group";
import { Checkmark } from "../components/ui/row-accessories";
import { errorText } from "../lib/api/user-error";
import { useSideInsets } from "../lib/layout/side-insets";
import { native, useMobileTokens, useThemedStyles } from "../lib/native/native";
import { rpcQuery, useSave } from "../lib/query/query";
import { useVpnOverview } from "../lib/vpn/use-vpn";
import { vpnProfileSummary, vpnRuntimeLabel } from "../lib/vpn/vpn-helpers";

type BotVpnAction =
  | { kind: "set"; profile: string | null; locked: boolean; autoFallback?: boolean }
  | { kind: "rotate" }
  | { kind: "resolvePrompt"; promptId: string; action: "switch" | "decline" };

export default function BotVpnScreen() {
  const { t } = useLingui();
  const router = useRouter();
  const sideInsets = useSideInsets();
  const tokens = useMobileTokens();
  const styles = useThemedStyles(createStyles);
  const { botId = "" } = useLocalSearchParams<{ botId?: string; name?: string }>();
  const overview = useVpnOverview({ enabled: Boolean(botId) });

  const data = overview.data;
  const botVpn = botId ? data?.bots[botId] : undefined;
  const profiles = data?.profiles ?? [];
  const pendingPrompt = data?.pendingPrompts?.find((p) => p.botId === botId);

  const vpnSave = useSave<BotVpnAction, unknown>({
    save: async (input, send) => {
      if (input.kind === "set") {
        await send("computer/setVpn", {
          botId,
          profile: input.profile,
          locked: input.locked,
          fallbackProfiles: botVpn?.fallbackProfiles,
          autoFallback: input.autoFallback ?? botVpn?.autoFallback,
        });
      } else if (input.kind === "rotate") {
        await send("computer/rotateVpn", { botId, reason: "manual" });
      } else {
        await send("computer/resolveVpnSwitchPrompt", {
          promptId: input.promptId,
          action: input.action,
        });
      }
    },
    stale: [rpcQuery("computer/vpnState").queryKey],
    onFailed: (error, input) => {
      const title =
        input.kind === "set"
          ? t`Could not update VPN`
          : input.kind === "rotate"
            ? t`Could not rotate VPN`
            : t`Could not resolve prompt`;
      Alert.alert(title, errorText(error, t`Try again.`));
    },
  });

  const busy = vpnSave.pending;

  function applyVpn(patch: {
    profile: string | null;
    locked: boolean;
    autoFallback?: boolean;
  }) {
    if (!botId) return;
    vpnSave.run({ kind: "set", ...patch });
  }

  function handleRotate() {
    if (!botId) return;
    vpnSave.run({ kind: "rotate" });
  }

  function handlePrompt(action: "switch" | "decline") {
    if (!pendingPrompt) return;
    vpnSave.run({ kind: "resolvePrompt", promptId: pendingPrompt.id, action });
  }

  return (
    <ScrollView
      style={[styles.screen, sideInsets]}
      contentContainerStyle={styles.content}
      contentInsetAdjustmentBehavior="automatic"
      refreshControl={
        <RefreshControl
          refreshing={overview.isRefetching}
          onRefresh={() => void overview.refetch()}
          tintColor={native.secondaryLabel}
        />
      }
    >
      {overview.isLoading && !data ? (
        <View style={styles.center}>
          <ActivityIndicator color={native.secondaryLabel} />
        </View>
      ) : data && !data.supported ? (
        <View style={styles.center}>
          <Text style={styles.mutedText}>{t`VPN is not enabled on this server.`}</Text>
        </View>
      ) : (
        <>
          {pendingPrompt ? (
            <View style={[styles.card, { backgroundColor: tokens.card }]}>
              <Text style={styles.title}>{t`VPN switch requested`}</Text>
              <Text style={styles.mutedText}>
                {pendingPrompt.suggestedProfile
                  ? t`${ph({ failed: pendingPrompt.failedProfile })} failed. Switch to ${ph({ next: pendingPrompt.suggestedProfile })}?`
                  : t`${ph({ failed: pendingPrompt.failedProfile })} failed.`}
              </Text>
              <View style={styles.actions}>
                <NativeActionButton
                  label={
                    pendingPrompt.suggestedProfile
                      ? t`Switch to ${ph({ next: pendingPrompt.suggestedProfile })}`
                      : t`Switch`
                  }
                  prominence="primary"
                  disabled={busy || !pendingPrompt.suggestedProfile}
                  onPress={() => void handlePrompt("switch")}
                />
                <NativeActionButton
                  label={t`Decline`}
                  prominence="secondary"
                  disabled={busy}
                  onPress={() => void handlePrompt("decline")}
                />
              </View>
            </View>
          ) : null}

          <SettingsGroup label={t`Current status`}>
            <SettingsRow
              title={t`Status`}
              value={botVpn ? vpnRuntimeLabel(botVpn.state) : t`Unknown`}
            />
            {botVpn?.exitIp ? (
              <SettingsRow
                title={t`Exit IP`}
                value={`${botVpn.exitIp}${botVpn.exitCountry ? ` (${botVpn.exitCountry.toUpperCase()})` : ""}`}
              />
            ) : null}
          </SettingsGroup>

          {botVpn?.vpnProfile ? (
            <NativeActionButton
              label={t`Rotate VPN`}
              prominence="secondary"
              disabled={busy}
              onPress={() => void handleRotate()}
            />
          ) : null}

          <SettingsGroup label={t`Profile`}>
            <SettingsRow
              key="direct"
              accessibilityRole="button"
              disabled={busy}
              title={t`Direct (No VPN)`}
              trailing={!botVpn?.vpnProfile ? <Checkmark /> : null}
              onPress={() => void applyVpn({ profile: null, locked: false })}
            />
            {profiles.map((profile) => {
              const selected = botVpn?.vpnProfile === profile.id;
              return (
                <SettingsRow
                  key={profile.id}
                  accessibilityRole="button"
                  disabled={busy}
                  title={profile.name}
                  detail={vpnProfileSummary(profile)}
                  trailing={selected ? <Checkmark /> : null}
                  onPress={() =>
                    void applyVpn({
                      profile: profile.id,
                      locked: botVpn?.vpnLocked ?? false,
                    })
                  }
                />
              );
            })}
          </SettingsGroup>

          {botVpn?.vpnProfile ? (
            <SettingsGroup label={t`Protection`}>
              <SettingsSwitch
                label={t`Kill switch`}
                value={botVpn.vpnLocked}
                disabled={busy || !data?.killSwitchAvailable}
                onChange={(locked) =>
                  void applyVpn({
                    profile: botVpn.vpnProfile,
                    locked,
                  })
                }
              />
              <SettingsSwitch
                label={t`Auto-fallback`}
                value={Boolean(botVpn.autoFallback)}
                disabled={busy}
                onChange={(autoFallback) =>
                  void applyVpn({
                    profile: botVpn.vpnProfile,
                    locked: botVpn.vpnLocked,
                    autoFallback,
                  })
                }
              />
            </SettingsGroup>
          ) : null}

          <SettingsGroup>
            <SettingsRow
              accessibilityRole="button"
              chevron="right"
              title={t`Manage VPN profiles`}
              onPress={() => router.push("/vpn")}
            />
          </SettingsGroup>
        </>
      )}
    </ScrollView>
  );
}

function createStyles() {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: native.groupedPage },
    content: { flexGrow: 1, paddingHorizontal: 16, paddingTop: 16, paddingBottom: 32, gap: 20 },
    center: {
      paddingVertical: 48,
      alignItems: "center",
      justifyContent: "center",
      gap: 12,
    },
    card: {
      borderRadius: 16,
      borderCurve: "continuous",
      padding: 16,
      gap: 8,
    },
    title: {
      color: native.label,
      fontSize: 16,
      fontWeight: "600",
    },
    mutedText: {
      color: native.secondaryLabel,
      fontSize: 14,
    },
    actions: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 8,
      marginTop: 4,
    },
  });
}
