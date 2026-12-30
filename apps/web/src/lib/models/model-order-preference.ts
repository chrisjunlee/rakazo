import { createStoredPreference } from "../preferences/stored-preference";

export const MODEL_ORDER_STORAGE_KEY = "rakazo.modelOrder";

export type ModelDropEdge = "before" | "after";

function uniqueNonEmptyStrings(items: readonly unknown[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of items) {
    if (typeof item !== "string" || item.length === 0 || seen.has(item)) continue;
    seen.add(item);
    result.push(item);
  }
  return result;
}

export function parseModelOrder(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? uniqueNonEmptyStrings(parsed) : [];
  } catch {
    return [];
  }
}

export function serializeModelOrder(order: readonly string[]): string | null {
  const cleaned = uniqueNonEmptyStrings(order);
  return cleaned.length > 0 ? JSON.stringify(cleaned) : null;
}

export const modelOrderPreference = createStoredPreference({
  key: MODEL_ORDER_STORAGE_KEY,
  parse: parseModelOrder,
  serialize: serializeModelOrder,
});

/**
 * Sorts items by their saved rank in `order`, leaving unseen items in their original default
 * order after the ranked ones. Keys in `order` that are absent from `items` are ignored.
 */
export function applyModelOrder<T extends { key: string }>(
  items: readonly T[],
  order: readonly string[],
): T[] {
  if (order.length === 0 || items.length <= 1) return [...items];
  const rank = new Map<string, number>();
  for (let index = 0; index < order.length; index++) {
    const key = order[index];
    if (key && !rank.has(key)) rank.set(key, index);
  }
  return items
    .map((item, index) => ({ item, index, rank: rank.get(item.key) }))
    .sort((left, right) => {
      if (left.rank !== undefined && right.rank !== undefined) return left.rank - right.rank;
      if (left.rank !== undefined) return -1;
      if (right.rank !== undefined) return 1;
      return left.index - right.index;
    })
    .map((entry) => entry.item);
}

/**
 * Moves `draggedKey` before or after `targetKey` inside `currentSectionKeys`, then splices the
 * updated section order back into `savedOrder` without disturbing keys from other providers,
 * collapsed older versions, or temporarily disconnected models.
 */
export function reorderModelKeys(
  currentSectionKeys: readonly string[],
  savedOrder: readonly string[],
  draggedKey: string,
  targetKey: string,
  edge: ModelDropEdge,
): string[] {
  const section = uniqueNonEmptyStrings(currentSectionKeys);
  if (draggedKey === targetKey || !section.includes(draggedKey) || !section.includes(targetKey)) {
    return [...savedOrder];
  }
  const withoutDragged = section.filter((key) => key !== draggedKey);
  const targetIndex = withoutDragged.indexOf(targetKey);
  if (targetIndex === -1) return [...savedOrder];
  const insertAt = edge === "after" ? targetIndex + 1 : targetIndex;
  const nextSection = [
    ...withoutDragged.slice(0, insertAt),
    draggedKey,
    ...withoutDragged.slice(insertAt),
  ];

  const sectionSet = new Set(section);
  const merged = uniqueNonEmptyStrings(savedOrder);
  let nextIndex = 0;
  for (let index = 0; index < merged.length; index++) {
    if (sectionSet.has(merged[index]!)) {
      merged[index] = nextSection[nextIndex++]!;
    }
  }
  while (nextIndex < nextSection.length) {
    merged.push(nextSection[nextIndex++]!);
  }
  return merged;
}
