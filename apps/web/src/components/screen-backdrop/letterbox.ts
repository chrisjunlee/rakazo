export type Rect = { x: number; y: number; width: number; height: number };

/** Bars thinner than this are left plain. */
export const MIN_BAR_PX = 12;

/**
 * The bars left around a screen scaled to fit (and centred in) a box. With no screen size known
 * the whole box counts, since the screen covers its own part anyway.
 */
export function letterboxBars(
  box: { width: number; height: number },
  screen: { width?: number | null; height?: number | null },
): Rect[] {
  const { width, height } = box;
  if (width <= 0 || height <= 0) return [];
  if (!screen.width || !screen.height) return [{ x: 0, y: 0, width, height }];
  const scale = Math.min(width / screen.width, height / screen.height);
  const shownWidth = screen.width * scale;
  const shownHeight = screen.height * scale;
  const side = (width - shownWidth) / 2;
  const top = (height - shownHeight) / 2;
  if (side >= MIN_BAR_PX)
    return [
      { x: 0, y: 0, width: side, height },
      { x: width - side, y: 0, width: side, height },
    ];
  if (top >= MIN_BAR_PX)
    return [
      { x: 0, y: 0, width, height: top },
      { x: 0, y: height - top, width, height: top },
    ];
  return [];
}
