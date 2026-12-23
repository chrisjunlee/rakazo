import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { memberLimits } from "@rakazo/contracts";
import { botModelKey, botModelState, displayName } from "@rakazo/core";
import { localizeModelEntry } from "@rakazo/i18n/model-provider";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { Alert, Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import { BotAvatar } from "../components/bots/bot-avatar";
import { useBotEmail, useBotEmailRows } from "../components/bots/bot-email";
import { botProfileMenuOptions, useBotProfileActions } from "../components/bots/bot-profile-menu";
import { glassHeaderOptions } from "../components/native/glass-title";
import { NativeActionButton } from "../components/native/native-action-button";
import { NativeSymbol } from "../components/native/native-symbol";
import {
  SettingsGroup,
  SettingsRow,
  SettingsSwitch,
  useStackedSettings,
} from "../components/settings/settings-group";
import { errorText } from "../lib/api/user-error";
import { useNotifyOnFinish } from "../lib/bots/bot-setting";
import { useSideInsets } from "../lib/layout/side-insets";
import { formatComputerStats } from "../lib/computers/computer-stats";
import { useVpnOverview } from "../lib/vpn/use-vpn";
import { botVpnRowValue } from "../lib/vpn/vpn-helpers";
import { native, useMobileTokens, useThemedStyles } from "../lib/native/native";
import { useQuery } from "@tanstack/react-query";
import { queryClient, rpcQuery } from "../lib/query/query";
import { useScreenQuery } from "../lib/query/screen-query";
import { useBotRoutines } from "../lib/routines/routine-store";

/** Keyed by the bot, so a switch saving for one bot never takes a tap meant for another. */
export default function BotProfile() {
  const { botId } = useLocalSearchParams<{ botId?: string }>();
  return <BotProfileScreen key={botId} />;
}

function BotProfileScreen() {
  const sideInsets = useSideInsets();
  const { t } = useLingui();
  const router = useRouter();
  const styles = useThemedStyles(createStyles);
  const tokens = useMobileTokens();
  const stacked = useStackedSettings();
  const { botId = "", name: nameParam } = useLocalSearchParams<{ botId?: string; name?: string }>();
  // Read on focus too, so edits made in Chat settings or a routine show on return.
  const bot = useScreenQuery(rpcQuery("bots/get", { botId }), { enabled: Boolean(botId) }).data;
  const computerRead = useScreenQuery(rpcQuery("computer/status", { botId }), {
    enabled: Boolean(botId),
  });
  // A stale Running or Asleep is worse than no state, so only this visit's answer shows.
  const computer =
    computerRead.isFetchedAfterMount && !computerRead.isError ? computerRead.data : null;
  const statsRead = useQuery(
    {
      ...rpcQuery("computer/stats", { botId }),
      enabled: Boolean(botId) && computer?.state === "running",
      refetchInterval: 5_000,
    },
    queryClient,
  );
  const stats = computer?.state === "running" ? formatComputerStats(statsRead.data) : null;
  const vpnOverview = useVpnOverview({ enabled: Boolean(botId) });
  const vpnLabel = vpnOverview.data?.supported
    ? botVpnRowValue(vpnOverview.data.bots[botId], vpnOverview.data.profiles)
    : undefined;
  const name = displayName(bot?.name ?? nameParam, t`Bot`);
  const { routines } = useBotRoutines(botId);
  const me = useScreenQuery(rpcQuery("me")).data;
  const catalog = useScreenQuery(rpcQuery("models/list")).data;
  const credentials = useScreenQuery(rpcQuery("models/credentials")).data;
  const spacePolicy = useScreenQuery(rpcQuery("spacePolicy/get")).data;
  const lockedModel = memberLimits(spacePolicy).model;
  const modelState =
    bot && me && catalog && credentials
      ? botModelState({
          credentials,
          catalog: catalog.map(localizeModelEntry),
          me,
          modelKey: botModelKey(bot),
        })
      : null;
  const modelLabel = lockedModel
    ? (catalog
        ?.map(localizeModelEntry)
        .find(
          (entry) => entry.provider === lockedModel.provider && entry.id === lockedModel.modelId,
        )?.label ?? lockedModel.modelId)
    : (modelState?.choices.find((choice) => choice.key === modelState.shownKey)?.label ??
      modelState?.selectedName ??
      undefined);
  const canChangeModel = Boolean(bot) && !lockedModel && (bot?.canEdit ?? true);
  const actions = useBotProfileActions(botId, name, {
    shareable: Boolean(me?.templateSharingEnabled && bot?.ownerId === me.userId),
    canManageAccess: bot?.canManageAccess ?? true,
    canClear: bot?.conversationMode === "private" || (bot?.canEdit ?? true),
  });
  // The chat list's Silence notifications saves the same setting.
  const notify = useNotifyOnFinish(botId, bot?.notifyOnFinish ?? true, (error) =>
    Alert.alert(t`Could not update notifications`, errorText(error, t`Try again.`)),
  );

  return (
    <ScrollView
      style={[styles.screen, sideInsets]}
      contentContainerStyle={[styles.content, stacked && styles.compactContent]}
      contentInsetAdjustmentBehavior="automatic"
    >
      <Stack.Screen
        options={{
          ...glassHeaderOptions(name),
          // The avatar and name below name the page; the bar title stays for the back menu.
          ...(Platform.OS === "ios" ? { headerTitle: "" } : null),
          ...(botId ? botProfileMenuOptions(actions, t`Bot actions`, tokens.foreground) : null),
        }}
      />
      <View style={styles.identity}>
        {bot ? (
          <BotAvatar
            color={bot.color}
            avatarSet={bot.avatarSet}
            identity={bot.id}
            size={96}
            status={bot.status}
          />
        ) : (
          <View style={styles.avatarSpace} />
        )}
        <Text accessibilityRole="header" style={styles.name}>
          {name}
        </Text>
        {stats ? (
          <View style={styles.telemetryRow}>
            <View style={styles.telemetryPill}>
              <Text style={styles.telemetryText}>{t`RAM ${stats.memory}`}</Text>
            </View>
            <View style={styles.telemetryPill}>
              <Text style={styles.telemetryText}>{t`CPU ${stats.cpu}`}</Text>
            </View>
          </View>
        ) : null}
        <NativeActionButton
          label={t`Edit`}
          prominence="secondary"
          style={styles.edit}
          onPress={() => router.push({ pathname: "/bot-settings", params: { botId } })}
        />
      </View>
      <SettingsGroup>
        <SettingsRow
          key="computer"
          accessibilityRole="button"
          chevron="right"
          title={t`Computer`}
          leading={
            <NativeSymbol
              ios="desktopcomputer"
              android="desktop-outline"
              color={tokens.mutedForeground}
            />
          }
          value={
            computer?.state === "running"
              ? t`Running`
              : computer?.state === "suspended"
                ? t`Asleep`
                : undefined
          }
          onPress={() => router.push({ pathname: "/computer", params: { botId, name } })}
        />
        {bot && vpnOverview.data?.supported ? (
          <SettingsRow
            key="vpn"
            accessibilityRole="button"
            chevron="right"
            title={t`VPN`}
            leading={
              <NativeSymbol
                ios="network"
                android="globe-outline"
                color={tokens.mutedForeground}
              />
            }
            value={vpnLabel}
            onPress={() => router.push({ pathname: "/bot-vpn", params: { botId, name } })}
          />
        ) : null}
        {bot ? (
          <SettingsRow
            key="model"
            accessibilityRole={canChangeModel ? "button" : undefined}
            chevron={canChangeModel ? "right" : undefined}
            disabled={!canChangeModel}
            title={t`Model`}
            leading={
              <NativeSymbol
                ios="cpu"
                android="hardware-chip-outline"
                color={tokens.mutedForeground}
              />
            }
            value={modelLabel}
            onPress={
              canChangeModel
                ? () => router.push({ pathname: "/chat-model", params: { botId } })
                : undefined
            }
          />
        ) : null}
        <SettingsRow
          key="routines"
          accessibilityRole="button"
          chevron="right"
          title={t`Routines`}
          leading={
            <NativeSymbol ios="clock" android="time-outline" color={tokens.mutedForeground} />
          }
          // Counts the routines that are switched on; nothing until the first read lands.
          value={
            routines
              ? t`${ph({ count: routines.filter((routine) => routine.active).length })} on`
              : undefined
          }
          onPress={() => router.push({ pathname: "/routines", params: { botId, name } })}
        />
        <SettingsRow
          key="pages"
          accessibilityRole="button"
          chevron="right"
          title={t`Pages`}
          leading={
            <NativeSymbol
              ios="doc.richtext"
              android="document-text-outline"
              color={tokens.mutedForeground}
            />
          }
          onPress={() => router.push({ pathname: "/pages", params: { botId } })}
        />
        <SettingsRow
          key="artifacts"
          accessibilityRole="button"
          chevron="right"
          title={t`Artifacts`}
          leading={
            <NativeSymbol ios="folder" android="folder-outline" color={tokens.mutedForeground} />
          }
          onPress={() => router.push({ pathname: "/artifacts", params: { botId } })}
        />
        {bot ? (
          <SettingsRow
            key="meetings"
            accessibilityRole="button"
            chevron="right"
            title={t`Meetings`}
            leading={
              <NativeSymbol ios="video" android="videocam-outline" color={tokens.mutedForeground} />
            }
            onPress={() => router.push({ pathname: "/meetings", params: { botId } })}
          />
        ) : null}
      </SettingsGroup>
      <BotEmailGroup botId={botId} botName={name} />
      {bot ? (
        <SettingsGroup footer={t`Get notified when this Bot finishes or needs input`}>
          <SettingsSwitch
            key="notifications"
            label={t`Notifications`}
            value={notify.value}
            onChange={notify.set}
          />
        </SettingsGroup>
      ) : null}
    </ScrollView>
  );
}

function createStyles() {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: native.groupedPage },
    content: { flexGrow: 1, paddingHorizontal: 16, paddingTop: 16, paddingBottom: 32, gap: 28 },
    compactContent: { paddingHorizontal: 8 },
    identity: { alignItems: "center", gap: 8 },
    edit: { alignSelf: "center", marginTop: 4 },
    avatarSpace: { width: 96, height: 96 },
    name: { color: native.label, fontSize: 22, fontWeight: "600", textAlign: "center" },
    telemetryRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 8,
    },
    telemetryPill: {
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderRadius: 999,
      backgroundColor: native.fill,
    },
    telemetryText: {
      color: native.secondaryLabel,
      fontSize: 12,
      fontWeight: "600",
      fontVariant: ["tabular-nums"],
    },
  });
}

/** The bot's address; on a server that receives email, offered until claimed. */
function BotEmailGroup({ botId, botName }: { botId: string; botName: string }) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const email = useBotEmail(botId);
  const rows = useBotEmailRows({ botId, botName, email });
  const [claiming, setClaiming] = useState(false);
  if (!email.address) return null;
  return (
    <SettingsGroup label={t`Email`}>
      {email.address.address || claiming
        ? rows
        : [
            <SettingsRow
              key="offer"
              accessibilityRole="button"
              title={t`Get an email address`}
              leading={
                <NativeSymbol
                  ios="envelope"
                  android="mail-outline"
                  color={tokens.mutedForeground}
                />
              }
              onPress={() => setClaiming(true)}
            />,
          ]}
    </SettingsGroup>
  );
}
