import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useRouter } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { formatFleetCost } from "../../lib/fleet/fleet-api";
import { useFleetInbox, useFleetOverview } from "../../lib/fleet/use-fleet";
import { native, useMobileTokens, useThemedStyles } from "../../lib/native/native";
import { NativeSymbol } from "../native/native-symbol";

export function FleetStatusTicker({ enabled }: { enabled: boolean }) {
  const { t } = useLingui();
  const router = useRouter();
  const tokens = useMobileTokens();
  const styles = useThemedStyles(createStyles);
  const overview = useFleetOverview({ enabled });
  const inbox = useFleetInbox({ enabled });

  if (!enabled || !overview.data || overview.data.summary.totalBots === 0) {
    return null;
  }

  const { summary } = overview.data;
  const attentionCount = Math.max(summary.needsAttentionCount, inbox.data?.length ?? 0);
  const costLabel = formatFleetCost(summary.todayCostUsd, summary.todayCostComplete);

  return (
    <View style={styles.container}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t`Mission Control`}
        onPress={() => router.push("/mission-control")}
        style={({ pressed }) => [styles.summaryPill, pressed && styles.pressed]}
      >
        <NativeSymbol
          ios="dot.radiowaves.left.and.right"
          android="pulse-outline"
          size={14}
          color={summary.workingCount > 0 ? tokens.primary : tokens.mutedForeground}
        />
        <Text numberOfLines={1} style={styles.summaryText}>
          {summary.workingCount > 0
            ? t`${ph({ count: summary.workingCount })} active · ${ph({ cost: costLabel })}`
            : t`${ph({ count: summary.totalBots })} bots · ${ph({ cost: costLabel })}`}
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t`Approvals Inbox`}
        onPress={() => router.push("/approvals-inbox")}
        style={({ pressed }) => [
          styles.inboxPill,
          attentionCount > 0 ? styles.inboxPillAlert : styles.inboxPillQuiet,
          pressed && styles.pressed,
        ]}
      >
        <Text
          numberOfLines={1}
          style={[
            styles.inboxText,
            attentionCount > 0 ? styles.inboxTextAlert : styles.inboxTextQuiet,
          ]}
        >
          {attentionCount > 0 ? t`${ph({ count: attentionCount })} pending` : t`Inbox`}
        </Text>
      </Pressable>
    </View>
  );
}

function createStyles() {
  const tokens = mobileTokensFallback();
  return StyleSheet.create({
    container: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 8,
      paddingHorizontal: 16,
      paddingBottom: 10,
    },
    summaryPill: {
      flex: 1,
      minHeight: 34,
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      paddingHorizontal: 12,
      borderRadius: 999,
      backgroundColor: native.fill,
    },
    summaryText: {
      color: native.label,
      fontSize: 13,
      fontWeight: "500",
      fontVariant: ["tabular-nums"],
    },
    inboxPill: {
      minHeight: 34,
      justifyContent: "center",
      paddingHorizontal: 12,
      borderRadius: 999,
    },
    inboxPillAlert: {
      backgroundColor: tokens.primary,
    },
    inboxPillQuiet: {
      backgroundColor: native.fill,
    },
    inboxText: {
      fontSize: 13,
      fontWeight: "600",
      fontVariant: ["tabular-nums"],
    },
    inboxTextAlert: {
      color: tokens.primaryForeground,
    },
    inboxTextQuiet: {
      color: native.secondaryLabel,
    },
    pressed: {
      opacity: 0.72,
    },
  });
}

function mobileTokensFallback() {
  return {
    primary: "#18181b",
    primaryForeground: "#ffffff",
  };
}
