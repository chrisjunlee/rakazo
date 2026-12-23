import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { FleetBotSummary, FleetRunStatus } from "@rakazo/contracts";
import { useRouter } from "expo-router";
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { NativeSymbol } from "../components/native/native-symbol";
import { SettingsGroup, SettingsRow } from "../components/settings/settings-group";
import { NativeActionButton } from "../components/native/native-action-button";
import { formatFleetCost } from "../lib/fleet/fleet-api";
import { useFleetOverview } from "../lib/fleet/use-fleet";
import { useSideInsets } from "../lib/layout/side-insets";
import { native, useMobileTokens, useThemedStyles } from "../lib/native/native";

function statusLabel(status: FleetRunStatus, t: ReturnType<typeof useLingui>["t"]): string {
  switch (status) {
    case "working":
      return t`Working`;
    case "waiting_input":
      return t`Needs input`;
    case "waiting_takeover":
      return t`Takeover`;
    case "failed":
      return t`Failed`;
    default:
      return t`Idle`;
  }
}

export default function MissionControlScreen() {
  const { t } = useLingui();
  const router = useRouter();
  const sideInsets = useSideInsets();
  const tokens = useMobileTokens();
  const styles = useThemedStyles(createStyles);
  const overview = useFleetOverview();

  const data = overview.data;
  const openBot = (bot: FleetBotSummary) => {
    if (bot.threadId) {
      router.push({ pathname: "/thread", params: { botId: bot.botId } });
      return;
    }
    router.push({ pathname: "/bot-profile", params: { botId: bot.botId, name: bot.name } });
  };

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
          <Text style={styles.emptyText}>{t`Could not load fleet overview.`}</Text>
          <NativeActionButton
            label={t`Try again`}
            prominence="primary"
            onPress={() => void overview.refetch()}
          />
        </View>
      ) : data ? (
        <>
          <SettingsGroup label={t`Fleet overview`}>
            <SettingsRow
              title={t`Active bots`}
              value={t`${ph({ working: data.summary.workingCount })} / ${ph({ total: data.summary.totalBots })}`}
            />
            <SettingsRow
              accessibilityRole="button"
              chevron="right"
              title={t`Needs attention`}
              value={String(data.summary.needsAttentionCount)}
              onPress={() => router.push("/approvals-inbox")}
            />
            {data.summary.vpnAlertsCount > 0 ? (
              <SettingsRow
                title={t`VPN alerts`}
                value={String(data.summary.vpnAlertsCount)}
              />
            ) : null}
            <SettingsRow
              title={t`Today's spend`}
              detail={data.summary.todayTimezone ?? undefined}
              value={formatFleetCost(data.summary.todayCostUsd, data.summary.todayCostComplete)}
            />
          </SettingsGroup>

          {data.bots.length === 0 ? (
            <View style={styles.center}>
              <Text style={styles.emptyText}>{t`No bots yet.`}</Text>
            </View>
          ) : (
            <SettingsGroup label={t`Bots`}>
              {data.bots.map((bot) => {
                const detailParts = [bot.spaceName, bot.modelId].filter(Boolean);
                const cost = formatFleetCost(bot.todayCostUsd, bot.todayCostComplete);
                const rightParts = [
                  statusLabel(bot.runStatus, t),
                  bot.pendingApprovalsCount > 0
                    ? t`${ph({ count: bot.pendingApprovalsCount })} pending`
                    : cost,
                ];
                return (
                  <SettingsRow
                    key={bot.botId}
                    accessibilityRole="button"
                    chevron="right"
                    title={bot.name}
                    detail={detailParts.join(" · ") || undefined}
                    value={rightParts.join(" · ")}
                    leading={
                      <NativeSymbol
                        ios={bot.runStatus === "working" ? "bolt.circle.fill" : "circle.fill"}
                        android={
                          bot.runStatus === "working" ? "flash-outline" : "ellipse-outline"
                        }
                        size={14}
                        color={
                          bot.runStatus === "failed"
                            ? tokens.destructive
                            : bot.runStatus === "waiting_input" ||
                                bot.runStatus === "waiting_takeover"
                              ? tokens.primary
                              : tokens.mutedForeground
                        }
                      />
                    }
                    onPress={() => openBot(bot)}
                  />
                );
              })}
            </SettingsGroup>
          )}
        </>
      ) : null}
    </ScrollView>
  );
}

function createStyles() {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: native.groupedPage },
    content: { flexGrow: 1, paddingHorizontal: 16, paddingTop: 16, paddingBottom: 32, gap: 24 },
    center: {
      paddingVertical: 48,
      alignItems: "center",
      justifyContent: "center",
      gap: 12,
    },
    emptyText: {
      color: native.secondaryLabel,
      fontSize: 15,
      textAlign: "center",
    },
  });
}
