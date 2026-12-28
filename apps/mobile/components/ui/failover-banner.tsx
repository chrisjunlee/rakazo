import { useLingui } from "@lingui/react/macro";
import { usePathname } from "expo-router";
import { Alert, Pressable, StyleSheet, Text, View } from "react-native";
import { shouldShowFailoverBanner, useFailoverState } from "../../lib/api/failover-state";
import { useMobileTokens } from "../../lib/native/native";
import { NativeActionButton } from "../native/native-action-button";
import { NativeSymbol } from "../native/native-symbol";

/** Compact bottom banner offering a one-tap switch when a configured failover server is healthy. */
export function FailoverBanner() {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const pathname = usePathname();
  const {
    reachable,
    candidate,
    switching,
    dismissed,
    inlineActive,
    isPrimaryReturn,
    switchToFailover,
    dismiss,
  } = useFailoverState();

  if (
    !shouldShowFailoverBanner({
      reachable,
      hasCandidate: candidate !== null,
      dismissed,
      inlineActive,
      pathname,
    }) ||
    !candidate
  ) {
    return null;
  }

  const host = candidate.host;
  const actionLabel = isPrimaryReturn
    ? t`Switch to primary server`
    : t`Switch to failover server`;

  const onSwitch = () => {
    void switchToFailover().then((result) => {
      if (!result.ok && !result.cancelled) {
        Alert.alert(t`Could not switch servers`, result.error);
      }
    });
  };

  return (
    <View
      accessibilityRole="alert"
      style={[
        styles.container,
        {
          backgroundColor: tokens.muted,
          borderColor: tokens.border,
        },
      ]}
    >
      <View style={styles.header}>
        <View style={styles.copy}>
          <Text style={[styles.title, { color: tokens.foreground }]}>
            {t`Server unreachable`}
          </Text>
          <Text style={[styles.subtitle, { color: tokens.mutedForeground }]}>
            {t`Failover available: ${host}`}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t`Dismiss`}
          hitSlop={8}
          onPress={dismiss}
          style={styles.dismiss}
        >
          <NativeSymbol ios="xmark" android="close" size={16} color={tokens.mutedForeground} />
        </Pressable>
      </View>
      <NativeActionButton
        label={switching ? t`Switching…` : actionLabel}
        size="compact"
        prominence="secondary"
        busy={switching}
        onPress={onSwitch}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    marginHorizontal: 16,
    marginTop: 8,
    marginBottom: 4,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 10,
  },
  header: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 12,
  },
  copy: {
    flex: 1,
    gap: 2,
  },
  title: {
    fontSize: 14,
    fontWeight: "600",
  },
  subtitle: {
    fontSize: 13,
  },
  dismiss: {
    padding: 2,
  },
});
