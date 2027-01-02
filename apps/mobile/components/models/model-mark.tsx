import type { ModelMark } from "@rakazo/core";
import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { useMobileTokens } from "../../lib/native/native";
import { NativeSymbol } from "../native/native-symbol";

/** A model maker's mark in its brand color (the given color when monochrome, or destructive red when uncensored), or a generic chip when it has none. */
export function ModelMarkIcon({
  mark,
  size,
  color,
}: {
  mark?: ModelMark;
  size: number;
  color: ColorValue;
}) {
  const tokens = useMobileTokens();
  if (!mark)
    return <NativeSymbol ios="cpu" android="hardware-chip-outline" size={size} color={color} />;
  return (
    <Svg width={size} height={size} viewBox={mark.viewBox} accessible={false}>
      <Path
        d={mark.path}
        fill={mark.uncensored ? tokens.destructive : (mark.color ?? color)}
        fillRule={mark.evenOdd ? "evenodd" : "nonzero"}
      />
    </Svg>
  );
}
