import { useLingui } from "@lingui/react/macro";
import type { StyleProp, ViewStyle } from "react-native";
import { Alert, Text, View } from "react-native";
import { useFailoverState } from "../../lib/api/failover-state";
import { useMobileTokens } from "../../lib/native/native";
import { NativeActionButton } from "../native/native-action-button";

/** A failed load with the way to try it again. */
export function LoadFailure({
  message,
  onRetry,
  actionLabel,
  centered = false,
  style,
}: {
  message: string;
  onRetry: () => void;
  actionLabel?: string;
  centered?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const { reachable, candidate, switching, isPrimaryReturn, switchToFailover } = useFailoverState({
    inline: true,
  });
  return (
    <View style={[{ gap: 8 }, centered && { alignItems: "center" }, style]}>
      <Text
        accessibilityRole="alert"
        style={[{ color: tokens.destructive, fontSize: 14 }, centered && { textAlign: "center" }]}
      >
        {message}
      </Text>
      <NativeActionButton
        label={actionLabel ?? t`Retry`}
        fill={false}
        prominence="secondary"
        style={centered ? { alignSelf: "center" } : undefined}
        onPress={onRetry}
      />
      {!reachable && candidate ? (
        <View style={[{ gap: 4 }, centered && { alignItems: "center" }]}>
          <NativeActionButton
            label={
              switching
                ? t`Switching…`
                : isPrimaryReturn
                  ? t`Switch to primary server`
                  : t`Switch to failover server`
            }
            fill={false}
            prominence="secondary"
            busy={switching}
            style={centered ? { alignSelf: "center" } : undefined}
            onPress={() => {
              void switchToFailover().then((result) => {
                if (!result.ok && !result.cancelled) {
                  Alert.alert(t`Could not switch servers`, result.error);
                }
              });
            }}
          />
          <Text
            style={[
              { color: tokens.mutedForeground, fontSize: 12 },
              centered && { textAlign: "center" },
            ]}
          >
            {candidate.host}
          </Text>
        </View>
      ) : null}
    </View>
  );
}
