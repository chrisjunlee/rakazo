export type { RosterDropAction, RosterDropTarget } from "./roster-drop.js";
export { resolveRosterDrop } from "./roster-drop.js";

export type BotListSection<T> = {
  key: string;
  title: string | null;
  bots: T[];
  depth?: number;
  parentId?: string | null;
  ancestorIds?: string[];
};

export type SectionNode<TSection extends { id: string; name: string; parentId?: string | null }> = {
  section: TSection;
  depth: number;
  parentId: string | null;
  ancestorIds: string[];
};

type Section = { id: string; name: string; parentId?: string | null };
type SectionedBot = { pinned: boolean; sectionId: string | null };

/** Depth-first tree ordering for nested sections; orphaned or cyclic parents fall back to root. */
export function orderBotSectionsTree<TSection extends Section>(
  sections: readonly TSection[],
): SectionNode<TSection>[] {
  const byId = new Map<string, TSection>();
  for (const section of sections) byId.set(section.id, section);

  const resolvedParent = new Map<string, string | null>();
  for (const section of sections) {
    let parentId = section.parentId ?? null;
    if (parentId && !byId.has(parentId)) {
      parentId = null;
    } else if (parentId) {
      const seen = new Set<string>([section.id]);
      let cursor: string | null = parentId;
      while (cursor) {
        if (seen.has(cursor)) {
          parentId = null;
          break;
        }
        seen.add(cursor);
        const next: string | null = byId.get(cursor)?.parentId ?? null;
        cursor = next && byId.has(next) ? next : null;
      }
    }
    resolvedParent.set(section.id, parentId);
  }

  const childrenByParent = new Map<string | null, TSection[]>();
  for (const section of sections) {
    const parentId = resolvedParent.get(section.id) ?? null;
    const list = childrenByParent.get(parentId) ?? [];
    list.push(section);
    childrenByParent.set(parentId, list);
  }

  const ordered: SectionNode<TSection>[] = [];
  const visit = (parentId: string | null, depth: number, ancestorIds: string[]) => {
    const children = childrenByParent.get(parentId);
    if (!children) return;
    for (const section of children) {
      ordered.push({ section, depth, parentId, ancestorIds });
      visit(section.id, depth + 1, [...ancestorIds, section.id]);
    }
  };
  visit(null, 0, []);
  return ordered;
}

/** All descendant section IDs below `sectionId` (excluding `sectionId` itself). */
export function sectionDescendantIds(
  sections: readonly { id: string; parentId?: string | null }[],
  sectionId: string,
): Set<string> {
  const childrenByParent = new Map<string, string[]>();
  for (const section of sections) {
    if (!section.parentId) continue;
    const list = childrenByParent.get(section.parentId) ?? [];
    list.push(section.id);
    childrenByParent.set(section.parentId, list);
  }
  const descendants = new Set<string>();
  const stack = [...(childrenByParent.get(sectionId) ?? [])];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (descendants.has(current) || current === sectionId) continue;
    descendants.add(current);
    const children = childrenByParent.get(current);
    if (children) stack.push(...children);
  }
  return descendants;
}

export function groupBotsForSidebar<T extends SectionedBot>(
  bots: readonly T[],
  sections: readonly Section[],
  options: { includeEmptySections?: boolean; labels?: { pinned: string; unassigned: string } } = {},
): BotListSection<T>[] {
  const orderedSections = orderBotSectionsTree(sections);
  const knownSectionIds = new Set(orderedSections.map((node) => node.section.id));
  const pinned: T[] = [];
  const sectionMembers = new Map<string, T[]>();
  const unassigned: T[] = [];
  const grouped: BotListSection<T>[] = [];

  for (const bot of bots) {
    if (bot.pinned) {
      pinned.push(bot);
    } else if (bot.sectionId && knownSectionIds.has(bot.sectionId)) {
      const members = sectionMembers.get(bot.sectionId) ?? [];
      members.push(bot);
      sectionMembers.set(bot.sectionId, members);
    } else {
      unassigned.push(bot);
    }
  }

  const populatedOrAncestor = new Set<string>();
  if (!options.includeEmptySections) {
    for (const node of orderedSections) {
      if ((sectionMembers.get(node.section.id)?.length ?? 0) > 0) {
        populatedOrAncestor.add(node.section.id);
        for (const ancestorId of node.ancestorIds) populatedOrAncestor.add(ancestorId);
      }
    }
  }

  if (pinned.length > 0) {
    grouped.push({ key: "pinned", title: options.labels?.pinned ?? "Pinned", bots: pinned });
  }
  for (const node of orderedSections) {
    const members = sectionMembers.get(node.section.id) ?? [];
    if (options.includeEmptySections || populatedOrAncestor.has(node.section.id)) {
      grouped.push({
        key: `section:${node.section.id}`,
        title: node.section.name,
        bots: members,
        depth: node.depth,
        parentId: node.parentId,
        ancestorIds: node.ancestorIds,
      });
    }
  }
  if (unassigned.length > 0) {
    grouped.push({
      key: "unassigned",
      title:
        pinned.length > 0 || sections.length > 0
          ? (options.labels?.unassigned ?? "Unassigned")
          : null,
      bots: unassigned,
    });
  }

  return grouped;
}

export function reorderBotTo<T extends { id: string }>(
  bots: readonly T[],
  sourceId: string,
  targetId: string,
  side?: "before" | "after",
): readonly T[] {
  const sourceIndex = bots.findIndex((bot) => bot.id === sourceId);
  const targetIndex = bots.findIndex((bot) => bot.id === targetId);
  if (sourceIndex < 0 || targetIndex < 0 || sourceIndex === targetIndex) return bots;
  const insertAt = side
    ? targetIndex + Number(side === "after") - Number(sourceIndex < targetIndex)
    : targetIndex;
  if (sourceIndex === insertAt) return bots;
  const reordered = [...bots];
  const [source] = reordered.splice(sourceIndex, 1);
  if (!source) return bots;
  reordered.splice(insertAt, 0, source);
  return reordered;
}
