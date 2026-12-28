import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Pressable, Text, View } from "react-native";
import { mobileTokens } from "../../lib/appearance/appearance";
import { GlassSurface } from "../native/glass-surface";

/** Replaces the composer while messages are being chosen to copy or delete together. */
export function SelectionBar({
  count,
  canCopy = count > 0,
  canDelete = false,
  deleting = false,
  onCancel,
  onCopy,
  onDelete,
}: {
  count: number;
  canCopy?: boolean;
  canDelete?: boolean;
  deleting?: boolean;
  onCancel: () => void;
  onCopy: () => void;
  onDelete?: () => void;
}) {
  const { t } = useLingui();
  const tokens = mobileTokens();
  return (
    <GlassSurface
      style={{
        marginTop: 12,
        borderRadius: 999,
        paddingHorizontal: 20,
        paddingVertical: 8,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
      }}
      fallbackStyle={{
        borderRadius: 14,
        borderWidth: 1,
        borderColor: tokens.glassStroke,
        backgroundColor: tokens.glassFill,
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t`Cancel`}
        accessibilityState={{ disabled: deleting }}
        disabled={deleting}
        hitSlop={8}
        onPress={onCancel}
        style={{ minHeight: 44, justifyContent: "center", opacity: deleting ? 0.4 : 1 }}
      >
        <Text style={{ color: tokens.foreground, fontSize: 17 }}>{t`Cancel`}</Text>
      </Pressable>
      <View style={{ flexShrink: 1 }}>
        <Text numberOfLines={1} style={{ color: tokens.mutedForeground, fontSize: 15 }}>
          {t`${plural(count, { one: "# selected", other: "# selected" })}`}
        </Text>
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 16 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t`Copy`}
          accessibilityState={{ disabled: !canCopy || deleting }}
          disabled={!canCopy || deleting}
          hitSlop={8}
          onPress={onCopy}
          style={{
            minHeight: 44,
            justifyContent: "center",
            opacity: !canCopy || deleting ? 0.4 : 1,
          }}
        >
          <Text
            style={{ color: tokens.foreground, fontSize: 17, fontWeight: "600" }}
          >{t`Copy`}</Text>
        </Pressable>
        {onDelete ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t`Delete`}
            accessibilityState={{ disabled: !canDelete || deleting }}
            disabled={!canDelete || deleting}
            hitSlop={8}
            onPress={onDelete}
            style={{
              minHeight: 44,
              justifyContent: "center",
              opacity: !canDelete || deleting ? 0.4 : 1,
            }}
          >
            <Text style={{ color: tokens.destructive, fontSize: 17, fontWeight: "600" }}>
              {t`Delete`}
            </Text>
          </Pressable>
        ) : null}
      </View>
    </GlassSurface>
  );
}
