import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { VpnProfileInfo, VpnSwitchPrompt } from "@rakazo/contracts";
import { VPN_PROFILE_MAX_BYTES, VPN_PROFILE_UPLOAD_LIMIT } from "@rakazo/contracts";
import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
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
import { NativeActionButton } from "../../components/native/native-action-button";
import { SettingsGroup, SettingsRow } from "../../components/settings/settings-group";
import { rpc } from "../../lib/api/api";
import { errorText } from "../../lib/api/user-error";
import { useSideInsets } from "../../lib/layout/side-insets";
import { native, useMobileTokens, useThemedStyles } from "../../lib/native/native";
import { invalidateVpnOverview, useVpnOverview } from "../../lib/vpn/use-vpn";
import { vpnProfileSummary, vpnTestOutcomeText } from "../../lib/vpn/vpn-helpers";

export default function VpnSettingsScreen() {
  const { t } = useLingui();
  const sideInsets = useSideInsets();
  const tokens = useMobileTokens();
  const styles = useThemedStyles(createStyles);
  const overview = useVpnOverview();
  const [uploading, setUploading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, string>>({});

  const data = overview.data;

  async function handleUpload() {
    setUploading(true);
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        multiple: true,
        copyToCacheDirectory: true,
        type: "*/*",
      });
      if (picked.canceled || !picked.assets.length) return;
      const assets = picked.assets.slice(0, VPN_PROFILE_UPLOAD_LIMIT);
      const files: Array<{ name: string; config: string }> = [];
      for (const asset of assets) {
        const config = await new File(asset.uri).text();
        if (config.length > VPN_PROFILE_MAX_BYTES) {
          Alert.alert(
            t`File too large`,
            t`${ph({ name: asset.name })} exceeds the WireGuard profile size limit.`,
          );
          return;
        }
        files.push({ name: asset.name, config });
      }
      const result = await rpc("computer/addVpnProfiles", { files });
      await invalidateVpnOverview();
      if (result.failed.length > 0) {
        Alert.alert(
          t`Some profiles were not added`,
          result.failed.map((f) => `${f.name}: ${f.message}`).join("\n"),
        );
      }
    } catch (error) {
      Alert.alert(t`Could not upload VPN profile`, errorText(error, t`Try again.`));
    } finally {
      setUploading(false);
    }
  }

  async function handleTest(profile: VpnProfileInfo) {
    setBusyId(profile.id);
    try {
      const result = await rpc("computer/testVpnProfile", { id: profile.id });
      setTestResults((prev) => ({ ...prev, [profile.id]: vpnTestOutcomeText(result) }));
      await invalidateVpnOverview();
    } catch (error) {
      Alert.alert(t`Test failed`, errorText(error, t`Try again.`));
    } finally {
      setBusyId((current) => (current === profile.id ? null : current));
    }
  }

  async function handleClearCooldown(profile: VpnProfileInfo) {
    setBusyId(profile.id);
    try {
      await rpc("computer/clearVpnCooldown", { id: profile.id });
      await invalidateVpnOverview();
    } catch (error) {
      Alert.alert(t`Could not clear cooldown`, errorText(error, t`Try again.`));
    } finally {
      setBusyId((current) => (current === profile.id ? null : current));
    }
  }

  function confirmRemove(profile: VpnProfileInfo) {
    Alert.alert(t`Remove VPN profile?`, profile.name, [
      { text: t`Cancel`, style: "cancel" },
      {
        text: t`Remove`,
        style: "destructive",
        onPress: () => {
          setBusyId(profile.id);
          void rpc("computer/removeVpnProfile", { id: profile.id })
            .then(() => invalidateVpnOverview())
            .catch((error) => Alert.alert(t`Could not remove profile`, errorText(error, t`Try again.`)))
            .finally(() => setBusyId((current) => (current === profile.id ? null : current)));
        },
      },
    ]);
  }

  async function handleResolvePrompt(prompt: VpnSwitchPrompt, action: "switch" | "decline") {
    setBusyId(prompt.id);
    try {
      await rpc("computer/resolveVpnSwitchPrompt", {
        promptId: prompt.id,
        action,
      });
      await invalidateVpnOverview();
    } catch (error) {
      Alert.alert(t`Could not resolve prompt`, errorText(error, t`Try again.`));
    } finally {
      setBusyId((current) => (current === prompt.id ? null : current));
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
      ) : overview.isError && !data ? (
        <View style={styles.center}>
          <Text style={styles.mutedText}>{t`Could not load VPN settings.`}</Text>
          <NativeActionButton
            label={t`Try again`}
            prominence="primary"
            onPress={() => void overview.refetch()}
          />
        </View>
      ) : data && !data.supported ? (
        <View style={styles.center}>
          <Text style={styles.mutedText}>{t`VPN is not enabled on this server.`}</Text>
        </View>
      ) : data ? (
        <>
          <SettingsGroup label={t`Host`}>
            <SettingsRow
              title={t`Server exit IP`}
              value={
                data.hostIp
                  ? `${data.hostIp}${data.hostCountry ? ` (${data.hostCountry.toUpperCase()})` : ""}`
                  : t`Unknown`
              }
            />
            <SettingsRow
              title={t`Kill switch`}
              value={data.killSwitchAvailable ? t`Available` : t`Unavailable`}
            />
          </SettingsGroup>

          {data.pendingPrompts?.length ? (
            <SettingsGroup label={t`Pending switch requests`}>
              {data.pendingPrompts.map((prompt) => {
                const busy = busyId === prompt.id;
                return (
                  <View key={prompt.id} style={[styles.card, { backgroundColor: tokens.card }]}>
                    <Text style={styles.title}>
                      {prompt.suggestedProfile
                        ? t`${ph({ failed: prompt.failedProfile })} → ${ph({ next: prompt.suggestedProfile })}`
                        : prompt.failedProfile}
                    </Text>
                    {prompt.failureReason ? (
                      <Text style={styles.mutedText}>{prompt.failureReason}</Text>
                    ) : null}
                    <View style={styles.actions}>
                      <NativeActionButton
                        label={t`Switch`}
                        prominence="primary"
                        disabled={busy || !prompt.suggestedProfile}
                        onPress={() => void handleResolvePrompt(prompt, "switch")}
                      />
                      <NativeActionButton
                        label={t`Decline`}
                        prominence="secondary"
                        disabled={busy}
                        onPress={() => void handleResolvePrompt(prompt, "decline")}
                      />
                    </View>
                  </View>
                );
              })}
            </SettingsGroup>
          ) : null}

          <NativeActionButton
            label={uploading ? t`Uploading…` : t`Add WireGuard profile`}
            prominence="primary"
            disabled={uploading}
            onPress={() => void handleUpload()}
          />

          <View style={styles.list}>
            <Text style={styles.sectionHeader}>{t`Profiles`}</Text>
            {data.profiles.length === 0 ? (
              <Text style={styles.mutedText}>{t`No VPN profiles added yet.`}</Text>
            ) : (
              data.profiles.map((profile) => {
                const busy = busyId === profile.id;
                const testText = testResults[profile.id];
                return (
                  <View key={profile.id} style={[styles.card, { backgroundColor: tokens.card }]}>
                    <Text style={styles.title}>{profile.name}</Text>
                    <Text style={styles.mutedText}>{vpnProfileSummary(profile)}</Text>
                    {profile.exitIp ? (
                      <Text style={styles.metaText}>{t`Exit IP: ${ph({ ip: profile.exitIp })}`}</Text>
                    ) : null}
                    {testText ? <Text style={styles.metaText}>{testText}</Text> : null}
                    <View style={styles.actions}>
                      <NativeActionButton
                        label={t`Test`}
                        prominence="secondary"
                        disabled={busy}
                        onPress={() => void handleTest(profile)}
                      />
                      {profile.cooldown ? (
                        <NativeActionButton
                          label={t`Clear cooldown`}
                          prominence="secondary"
                          disabled={busy}
                          onPress={() => void handleClearCooldown(profile)}
                        />
                      ) : null}
                      {!profile.shared ? (
                        <NativeActionButton
                          label={t`Remove`}
                          prominence="secondary"
                          disabled={busy}
                          onPress={() => confirmRemove(profile)}
                        />
                      ) : null}
                    </View>
                  </View>
                );
              })
            )}
          </View>
        </>
      ) : null}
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
    list: { gap: 12 },
    sectionHeader: {
      color: native.secondaryLabel,
      fontSize: 13,
      fontWeight: "600",
      paddingStart: 16,
      textTransform: "uppercase",
    },
    card: {
      borderRadius: 16,
      borderCurve: "continuous",
      padding: 16,
      gap: 6,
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
    metaText: {
      color: native.label,
      fontSize: 13,
    },
    actions: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 8,
      marginTop: 6,
    },
  });
}
