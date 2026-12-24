import { describe, expect, it } from "vitest";
import {
  groupBotsForSidebar,
  orderBotSectionsTree,
  reorderBotTo,
  sectionDescendantIds,
} from "./bot-sections.js";

const sections = [
  { id: "work", name: "Work" },
  { id: "home", name: "Home" },
];

describe("groupBotsForSidebar", () => {
  it("labels only built-in groups and preserves keys and the heading-free list", () => {
    const labels = { pinned: "Angeheftet", unassigned: "Nicht zugewiesen" };
    const bots = [
      { id: "pin", pinned: true, sectionId: null },
      { id: "loose", pinned: false, sectionId: null },
    ];
    expect(
      groupBotsForSidebar(bots, [{ id: "custom", name: "Pinned" }], {
        labels,
        includeEmptySections: true,
      }).map(({ key, title }) => [key, title]),
    ).toEqual([
      ["pinned", labels.pinned],
      ["section:custom", "Pinned"],
      ["unassigned", labels.unassigned],
    ]);
    expect(groupBotsForSidebar([bots[1]!], [], { labels })[0]?.title).toBeNull();
  });
  it("keeps pinned bots in one top-level group without duplicating them", () => {
    const groups = groupBotsForSidebar(
      [
        { id: "pinned", pinned: true, sectionId: "home" },
        { id: "work", pinned: false, sectionId: "work" },
        { id: "home", pinned: false, sectionId: "home" },
        { id: "loose", pinned: false, sectionId: null },
      ],
      sections,
    );

    expect(groups.map((group) => [group.title, group.bots.map((bot) => bot.id)])).toEqual([
      ["Pinned", ["pinned"]],
      ["Work", ["work"]],
      ["Home", ["home"]],
      ["Unassigned", ["loose"]],
    ]);
  });

  it("treats bots pointing at an unavailable section as unassigned", () => {
    const groups = groupBotsForSidebar(
      [{ id: "orphan", pinned: false, sectionId: "missing" }],
      sections,
    );
    expect(groups).toEqual([
      {
        key: "unassigned",
        title: "Unassigned",
        bots: [{ id: "orphan", pinned: false, sectionId: "missing" }],
      },
    ]);
  });

  it("does not add a heading before sections or pins exist", () => {
    const groups = groupBotsForSidebar([{ id: "first", pinned: false, sectionId: null }], []);
    expect(groups[0]?.title).toBeNull();
  });

  it("orders nested sections depth-first and keeps ancestor headings when descendants have bots", () => {
    const nested = [
      { id: "lab", name: "Inter Laboratory", parentId: null },
      { id: "pi", name: "PI", parentId: "lab" },
      { id: "petri", name: "PT Petri dish", parentId: "lab" },
      { id: "sub", name: "Culture", parentId: "petri" },
      { id: "other", name: "Other", parentId: null },
    ];
    const groups = groupBotsForSidebar([{ id: "b1", pinned: false, sectionId: "sub" }], nested);
    expect(
      groups.map((g) => ({
        key: g.key,
        depth: g.depth,
        parentId: g.parentId,
        ancestorIds: g.ancestorIds,
        bots: g.bots.map((b) => b.id),
      })),
    ).toEqual([
      { key: "section:lab", depth: 0, parentId: null, ancestorIds: [], bots: [] },
      { key: "section:petri", depth: 1, parentId: "lab", ancestorIds: ["lab"], bots: [] },
      {
        key: "section:sub",
        depth: 2,
        parentId: "petri",
        ancestorIds: ["lab", "petri"],
        bots: ["b1"],
      },
    ]);
  });
});

describe("orderBotSectionsTree & sectionDescendantIds", () => {
  it("handles orphaned parents and cycles safely without dropping sections", () => {
    const ordered = orderBotSectionsTree([
      { id: "a", name: "A", parentId: "b" },
      { id: "b", name: "B", parentId: "a" },
      { id: "c", name: "C", parentId: "missing" },
    ]);
    expect(ordered.map((n) => [n.section.id, n.depth, n.parentId])).toEqual([
      ["a", 0, null],
      ["b", 0, null],
      ["c", 0, null],
    ]);
  });

  it("collects all descendants recursively", () => {
    const descendants = sectionDescendantIds(
      [
        { id: "lab", parentId: null },
        { id: "petri", parentId: "lab" },
        { id: "culture", parentId: "petri" },
        { id: "pi", parentId: "lab" },
        { id: "other", parentId: null },
      ],
      "lab",
    );
    expect([...descendants].sort()).toEqual(["culture", "petri", "pi"]);
  });
});

describe("reorderBotTo", () => {
  const bots = [{ id: "a" }, { id: "b" }, { id: "c" }];

  it("moves a bot to the target bot's position in either direction", () => {
    expect(reorderBotTo(bots, "a", "c").map((bot) => bot.id)).toEqual(["b", "c", "a"]);
    expect(reorderBotTo(bots, "c", "a").map((bot) => bot.id)).toEqual(["c", "a", "b"]);
  });

  it("places a bot on the requested side regardless of its original direction", () => {
    const reordered = reorderBotTo(bots, "a", "c", "before");
    expect(reordered.map((bot) => bot.id)).toEqual(["b", "a", "c"]);
    expect(reorderBotTo(reordered, "a", "c", "before")).toBe(reordered);
  });

  it("leaves the list alone when either bot is missing or unchanged", () => {
    expect(reorderBotTo(bots, "a", "missing")).toBe(bots);
    expect(reorderBotTo(bots, "a", "a")).toBe(bots);
  });
});
