import type { ModelCatalogEntry, ModelCredential } from "@rakazo/contracts";
import { canonicalPiProviderId, OPENAI_COMPATIBLE_PROVIDER_ID } from "@rakazo/contracts";
import { connectedModelChoices, connectionForModelChoice, modelOptionKey } from "@rakazo/core";
import type { DragEvent, KeyboardEvent, MouseEvent } from "react";
import { useRef, useState } from "react";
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

/**
 * Resolves the `rakazo.modelOrder` key for a model on a connection, matching the exact key
 * format emitted by `ChatModelPicker` (`connectedModelChoices` with `byConnection: true`).
 */
export function connectionModelKeyResolver(options: {
  provider: string;
  credential?: ModelCredential;
  credentials?: readonly ModelCredential[];
  catalog?: readonly ModelCatalogEntry[];
}): (modelId: string) => string {
  const { provider, credential, credentials = [], catalog = [] } = options;
  const canonicalProvider = canonicalPiProviderId(credential?.provider ?? provider);
  if (!credential?.id || credentials.length === 0) {
    return (modelId) => modelOptionKey(canonicalProvider, modelId);
  }
  const sameProviderCount = credentials.filter(
    (entry) => canonicalPiProviderId(entry.provider) === canonicalProvider,
  ).length;
  if (sameProviderCount <= 1) {
    return (modelId) => modelOptionKey(canonicalProvider, modelId);
  }
  const choices = connectedModelChoices(credentials, catalog, { byConnection: true });
  const keyByModelId = new Map<string, string>();
  for (const choice of choices) {
    if (canonicalPiProviderId(choice.provider) !== canonicalProvider) continue;
    if (choice.credentialId === credential.id) {
      keyByModelId.set(choice.modelId, choice.key);
    } else if (
      !choice.credentialId &&
      connectionForModelChoice(credentials, choice)?.id === credential.id
    ) {
      keyByModelId.set(choice.modelId, choice.key);
    }
  }
  const otherCompatibleModelIds =
    canonicalProvider === OPENAI_COMPATIBLE_PROVIDER_ID
      ? new Set(
          credentials
            .filter(
              (entry) =>
                entry.id !== credential.id &&
                canonicalPiProviderId(entry.provider) === canonicalProvider,
            )
            .flatMap((entry) => [
              ...(entry.enabledModelIds ?? []),
              ...(entry.modelId ? [entry.modelId] : []),
            ]),
        )
      : null;

  return (modelId) => {
    const exact = keyByModelId.get(modelId);
    if (exact) return exact;
    if (canonicalProvider === OPENAI_COMPATIBLE_PROVIDER_ID) {
      return otherCompatibleModelIds?.has(modelId)
        ? modelOptionKey(canonicalProvider, modelId, credential.id)
        : modelOptionKey(canonicalProvider, modelId);
    }
    return modelOptionKey(canonicalProvider, modelId, credential.id);
  };
}

/**
 * Shared drag-and-drop and `Alt+ArrowUp`/`Alt+ArrowDown` keyboard reordering for model lists,
 * with stray post-drag click suppression.
 */
export function useModelReorder({
  orderedKeys,
  enabled,
}: {
  orderedKeys: readonly string[];
  enabled: boolean;
}) {
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ key: string; edge: ModelDropEdge } | null>(null);
  const dragRef = useRef<string | null>(null);
  const suppressClickKeyRef = useRef<string | null>(null);

  function clearDrag() {
    dragRef.current = null;
    setDragKey(null);
    setDropTarget(null);
  }

  if (!enabled && (dragKey || dropTarget)) clearDrag();

  function commitReorder(draggedKey: string, targetKey: string, edge: ModelDropEdge) {
    const next = reorderModelKeys(
      orderedKeys,
      modelOrderPreference.get(),
      draggedKey,
      targetKey,
      edge,
    );
    modelOrderPreference.set(next);
  }

  function consumeSuppressedClick(key: string): boolean {
    if (dragRef.current) return true;
    if (suppressClickKeyRef.current === key) {
      suppressClickKeyRef.current = null;
      return true;
    }
    return false;
  }

  function getRow(key: string) {
    const canDrag = enabled && Boolean(key) && orderedKeys.length > 1;
    const isDragging = dragKey === key;
    const activeDropEdge = dropTarget?.key === key ? dropTarget.edge : null;

    return {
      canDrag,
      isDragging,
      activeDropEdge,
      props: {
        "data-model-key": key || undefined,
        "data-drop-edge": activeDropEdge ?? undefined,
        draggable: canDrag,
        onPointerDown: () => {
          suppressClickKeyRef.current = null;
        },
        onClickCapture: (event: MouseEvent<HTMLElement>) => {
          if (!consumeSuppressedClick(key)) return;
          event.preventDefault();
          event.stopPropagation();
        },
        onDragStart: (event: DragEvent<HTMLElement>) => {
          if (!canDrag) return;
          event.stopPropagation();
          dragRef.current = key;
          suppressClickKeyRef.current = key;
          setDragKey(key);
          setDropTarget(null);
          if (event.dataTransfer) {
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData("text/plain", key);
          }
        },
        onDragOver: (event: DragEvent<HTMLElement>) => {
          const active = dragRef.current;
          if (!canDrag || !active || active === key) return;
          event.preventDefault();
          event.stopPropagation();
          if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
          const box = event.currentTarget.getBoundingClientRect();
          const edge: ModelDropEdge = event.clientY > box.top + box.height / 2 ? "after" : "before";
          if (dropTarget?.key !== key || dropTarget.edge !== edge) {
            setDropTarget({ key, edge });
          }
        },
        onDragLeave: (event: DragEvent<HTMLElement>) => {
          if (
            dropTarget?.key === key &&
            !event.currentTarget.contains(event.relatedTarget as Node | null)
          ) {
            setDropTarget(null);
          }
        },
        onDrop: (event: DragEvent<HTMLElement>) => {
          const active = dragRef.current;
          if (!canDrag || !active || active === key) return;
          event.preventDefault();
          event.stopPropagation();
          const box = event.currentTarget.getBoundingClientRect();
          const edge: ModelDropEdge =
            dropTarget?.key === key && event.clientY === 0
              ? dropTarget.edge
              : event.clientY > box.top + box.height / 2
                ? "after"
                : "before";
          commitReorder(active, key, edge);
          clearDrag();
        },
        onDragEnd: () => {
          clearDrag();
        },
        onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
          if (!canDrag || !event.altKey) return;
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
          const index = orderedKeys.indexOf(key);
          if (index === -1) return;
          const neighbor = orderedKeys[index + (event.key === "ArrowUp" ? -1 : 1)];
          if (!neighbor) return;
          event.preventDefault();
          event.stopPropagation();
          commitReorder(key, neighbor, event.key === "ArrowUp" ? "before" : "after");
        },
      },
    };
  }

  return {
    getRow,
    isDragActive: () => dragRef.current !== null,
  };
}
