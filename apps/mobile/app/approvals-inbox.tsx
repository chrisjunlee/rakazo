import { useLingui } from "@lingui/react/macro";
import type { FleetInboxItem, FleetInboxResolveItem } from "@rakazo/contracts";
import { useRouter } from "expo-router";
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
import { errorText } from "../lib/api/user-error";
import { useFleetInbox, useResolveFleetInbox } from "../lib/fleet/use-fleet";
import { useSideInsets } from "../lib/layout/side-insets";
import { native, useMobileTokens, useThemedStyles } from "../lib/native/native";

function kindLabel(kind: FleetInboxItem["kind"], t: ReturnType<typeof useLingui>["t"]): string {
  switch (kind) {
    case "approval":
      return t`Approval`;
    case "tool_question":
      return t`Question`;
    case "takeover":
      return t`Takeover`;
    case "vpn_switch":
      return t`VPN switch`;
  }
}

export default function ApprovalsInboxScreen() {
  const { t } = useLingui();
  const router = useRouter();
  const sideInsets = useSideInsets();
  const tokens = useMobileTokens();
  const styles = useThemedStyles(createStyles);
  const inbox = useFleetInbox();
  const resolveMutation = useResolveFleetInbox();
  const [pendingId, setPendingId] = useState<string | null>(null);

  const items = inbox.data ?? [];

  const handleResolve = async (
    item: FleetInboxItem,
    action: FleetInboxResolveItem["action"],
  ) => {
    setPendingId(item.id);
    try {
      const payload: FleetInboxResolveItem = {
        id: item.id,
        kind: item.kind,
        spaceId: item.spaceId,
        botId: item.botId ?? undefined,
        threadId: item.threadId ?? undefined,
        runId: item.runId ?? undefined,
        messageId: item.messageId ?? undefined,
        promptId: item.promptId ?? undefined,
        action,
      };
      const result = await resolveMutation.mutateAsync([payload]);
      if (result.failed.length > 0) {
        Alert.alert(t`Could not resolve`, result.failed[0]!.error);
      }
    } catch (error) {
      Alert.alert(t`Could not resolve`, errorText(error, t`Try again.`));
    } finally {
      setPendingId((current) => (current === item.id ? null : current));
    }
  };

  return (
    <ScrollView
      style={[styles.screen, sideInsets]}
      contentContainerStyle={styles.content}
      contentInsetAdjustmentBehavior="automatic"
      refreshControl={
        <RefreshControl
          refreshing={inbox.isRefetching}
          onRefresh={() => void inbox.refetch()}
          tintColor={native.secondaryLabel}
        />
      }
    >
      {inbox.isLoading && !inbox.data ? (
        <View style={styles.center}>
          <ActivityIndicator color={native.secondaryLabel} />
        </View>
      ) : inbox.isError && !inbox.data ? (
        <View style={styles.center}>
          <Text style={styles.emptyText}>{t`Could not load approvals inbox.`}</Text>
          <NativeActionButton
            label={t`Try again`}
            prominence="primary"
            onPress={() => void inbox.refetch()}
          />
        </View>
      ) : items.length === 0 ? (
        <View style={styles.center}>
          <Text style={styles.emptyTitle}>{t`All caught up`}</Text>
          <Text style={styles.emptyText}>{t`No pending approvals or requests.`}</Text>
        </View>
      ) : (
        items.map((item) => {
          const busy = pendingId === item.id;
          const metaParts = [item.botName, item.spaceName].filter(Boolean);
          const hasDone = item.actions.some((a) => a.id === "done");
          const hasSkip = item.actions.some((a) => a.id === "skip");
          return (
            <View key={item.id} style={[styles.card, { backgroundColor: tokens.card }]}>
              <View style={styles.cardHeader}>
                <View style={styles.badge}>
                  <Text style={styles.badgeText}>{kindLabel(item.kind, t)}</Text>
                </View>
                {metaParts.length > 0 ? (
                  <Text numberOfLines={1} style={styles.metaText}>
                    {metaParts.join(" · ")}
                  </Text>
                ) : null}
              </View>
              <Text style={styles.title}>{item.title}</Text>
              {item.detail ? <Text style={styles.detail}>{item.detail}</Text> : null}
              <View style={styles.actions}>
                {item.kind === "approval" ? (
                  <>
                    <NativeActionButton
                      label={t`Approve`}
                      prominence="primary"
                      disabled={busy}
                      onPress={() => void handleResolve(item, "approve")}
                    />
                    <NativeActionButton
                      label={t`Deny`}
                      prominence="secondary"
                      disabled={busy}
                      onPress={() => void handleResolve(item, "deny")}
                    />
                  </>
                ) : item.kind === "vpn_switch" ? (
                  <>
                    <NativeActionButton
                      label={t`Switch`}
                      prominence="primary"
                      disabled={busy}
                      onPress={() => void handleResolve(item, "switch")}
                    />
                    <NativeActionButton
                      label={t`Decline`}
                      prominence="secondary"
                      disabled={busy}
                      onPress={() => void handleResolve(item, "decline")}
                    />
                  </>
                ) : (
                  <>
                    {item.botId ? (
                      <NativeActionButton
                        label={t`Open chat`}
                        prominence="primary"
                        disabled={busy}
                        onPress={() =>
                          router.push({ pathname: "/thread", params: { botId: item.botId! } })
                        }
                      />
                    ) : null}
                    {hasDone ? (
                      <NativeActionButton
                        label={t`Done`}
                        prominence="secondary"
                        disabled={busy}
                        onPress={() => void handleResolve(item, "done")}
                      />
                    ) : null}
                    {hasSkip ? (
                      <NativeActionButton
                        label={t`Skip`}
                        prominence="secondary"
                        disabled={busy}
                        onPress={() => void handleResolve(item, "skip")}
                      />
                    ) : null}
                  </>
                )}
              </View>
            </View>
          );
        })
      )}
    </ScrollView>
  );
}

function createStyles() {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: native.groupedPage },
    content: { flexGrow: 1, paddingHorizontal: 16, paddingTop: 16, paddingBottom: 32, gap: 12 },
    center: {
      paddingVertical: 48,
      alignItems: "center",
      justifyContent: "center",
      gap: 8,
    },
    emptyTitle: {
      color: native.label,
      fontSize: 17,
      fontWeight: "600",
    },
    emptyText: {
      color: native.secondaryLabel,
      fontSize: 15,
      textAlign: "center",
    },
    card: {
      borderRadius: 16,
      borderCurve: "continuous",
      padding: 16,
      gap: 8,
    },
    cardHeader: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
    },
    badge: {
      paddingHorizontal: 8,
      paddingVertical: 2,
      borderRadius: 999,
      backgroundColor: native.fill,
    },
    badgeText: {
      color: native.secondaryLabel,
      fontSize: 12,
      fontWeight: "600",
    },
    metaText: {
      flex: 1,
      color: native.secondaryLabel,
      fontSize: 13,
    },
    title: {
      color: native.label,
      fontSize: 16,
      fontWeight: "600",
    },
    detail: {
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
