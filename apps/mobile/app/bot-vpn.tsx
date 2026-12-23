import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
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
import { rpc } from "../lib/api/api";
import { errorText } from "../lib/api/user-error";
import { useSideInsets } from "../lib/layout/side-insets";
import { native, useMobileTokens, useThemedStyles } from "../lib/native/native";
import { invalidateVpnOverview, useVpnOverview } from "../lib/vpn/use-vpn";
import { vpnProfileSummary, vpnRuntimeLabel } from "../lib/vpn/vpn-helpers";

export default function BotVpnScreen() {
  const { t } = useLingui();
  const router = useRouter();
  const sideInsets = useSideInsets();
  const tokens = useMobileTokens();
  const styles = useThemedStyles(createStyles);
  const { botId = "" } = useLocalSearchParams<{ botId?: string; name?: string }>();
  const overview = useVpnOverview({ enabled: Boolean(botId) });
  const [busy, setBusy] = useState(false);

  const data = overview.data;
  const botVpn = botId ? data?.bots[botId] : undefined;
  const profiles = data?.profiles ?? [];
  const pendingPrompt = data?.pendingPrompts?.find((p) => p.botId === botId);

  async function applyVpn(patch: {
    profile: string | null;
    locked: boolean;
    autoFallback?: boolean;
  }) {
    if (!botId) return;
    setBusy(true);
    try {
      await rpc("computer/setVpn", {
        botId,
        profile: patch.profile,
        locked: patch.locked,
        fallbackProfiles: botVpn?.fallbackProfiles,
        autoFallback: patch.autoFallback ?? botVpn?.autoFallback,
      });
      await invalidateVpnOverview();
    } catch (error) {
      Alert.alert(t`Could not update VPN`, errorText(error, t`Try again.`));
    } finally {
      setBusy(false);
    }
  }

  async function handleRotate() {
    if (!botId) return;
    setBusy(true);
    try {
      await rpc("computer/rotateVpn", { botId, reason: "manual" });
      await invalidateVpnOverview();
    } catch (error) {
      Alert.alert(t`Could not rotate VPN`, errorText(error, t`Try again.`));
    } finally {
      setBusy(false);
    }
  }

  async function handlePrompt(action: "switch" | "decline") {
    if (!pendingPrompt) return;
    setBusy(true);
    try {
      await rpc("computer/resolveVpnSwitchPrompt", {
        promptId: pendingPrompt.id,
        action,
      });
      await invalidateVpnOverview();
    } catch (error) {
      Alert.alert(t`Could not resolve prompt`, errorText(error, t`Try again.`));
    } finally {
      setBusy(false);
    }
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
