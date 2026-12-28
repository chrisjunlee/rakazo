// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import type { Space, SpaceBot } from "@rakazo/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SidebarRoster } from "./sidebar-roster";
import { sidebarGroupsForSpaces } from "./space-sidebar";

function makeBot(
  id: string,
  name: string,
  spaceId: string,
  overrides: Partial<SpaceBot> = {},
): SpaceBot {
  return {
    id,
    spaceId,
    name,
    title: "",
    color: "#F97316",
    notifyOnFinish: false,
    pinned: false,
    sectionId: null,
    unread: false,
    parentBotId: null,
    preview: "hello",
    status: "idle",
    runErrorId: null,
    updatedAt: "2026-12-28T10:00:00.000Z",
    conversationMode: "shared",
    ...overrides,
  };
}

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
  i18n.load("en", {});
  i18n.activate("en");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("SidebarRoster urgency indicators", () => {
  it("shows a Done badge on unseen completed bots and rolls up worst urgency to collapsed sections and spaces", () => {
    const spaces: Space[] = [
      {
        id: "space-1",
        name: "Work",
        isDefault: true,
        hasContent: true,
        bots: [
          makeBot("b-done", "Scout", "space-1", {
            sectionId: "sec-parent",
            unread: true,
            hasUnseenCompletedRun: true,
          }),
          makeBot("b-blocked", "Deploy", "space-1", {
            sectionId: "sec-child",
            status: "waiting_input",
          }),
          makeBot("b-working", "Builder", "space-1", {
            sectionId: "sec-work",
            status: "running",
          }),
        ],
        groups: [],
        externalConversations: [],
        botSections: [
          {
            id: "sec-parent",
            parentId: null,
            name: "Ops",
            position: 0,
            createdAt: "",
            updatedAt: "",
          },
          {
            id: "sec-child",
            parentId: "sec-parent",
            name: "Releases",
            position: 0,
            createdAt: "",
            updatedAt: "",
          },
          {
            id: "sec-work",
            parentId: null,
            name: "Build",
            position: 1,
            createdAt: "",
            updatedAt: "",
          },
        ],
      },
      {
        id: "space-2",
        name: "Research",
        isDefault: false,
        hasContent: true,
        bots: [
          makeBot("b-space2-done", "Reader", "space-2", {
            unread: true,
            hasUnseenCompletedRun: true,
          }),
        ],
        groups: [],
        externalConversations: [],
        botSections: [],
      },
    ];
    const groups = sidebarGroupsForSpaces<SpaceBot, Space["groups"][number]>(spaces, "");
    act(() => {
      root.render(
        <I18nProvider i18n={i18n}>
          <SidebarRoster
            inbox={{ options: [], selected: undefined, labels: new Map(), spaces: [] }}
            setFilter={() => undefined}
            sidebarGroups={groups}
            collapsedSidebarSections={
              new Set(["space:space-1:section:sec-parent", "space:space-2"])
            }
            bootstrapMe={{ spaceId: "space-1" }}
            botSections={spaces[0]!.botSections}
            spaces={spaces}
            rosterDropKey={null}
            setRosterDropKey={() => undefined}
            rosterDropAction={() => null}
            applyRosterDrop={() => undefined}
            openSpaceChat={() => undefined}
            openSpaceSettings={() => undefined}
            setRenameSectionTarget={() => undefined}
            setDeleteSectionTarget={() => undefined}
            toggleSidebarSection={() => undefined}
            inGroup={false}
            active={undefined}
            activeGroup={undefined}
            botsSidebarDensity="comfortable"
            dismissedRunErrorIds={new Set()}
            displayedRunError={null}
            draggedBotId={null}
            setDraggedBotId={() => undefined}
            chatMenu={{ menu: null, setMenu: () => undefined, content: null, has: () => false }}
            reorderRosterBot={() => undefined}
            activeSnapshot={null}
          />
        </I18nProvider>,
      );
    });

    // Collapsed section sec-parent rolls up descendant sec-child's blocked over its own done.
    const parentSection = host.querySelector(
      '[data-sidebar-group="space:space-1:section:sec-parent"]',
    );
    expect(
      parentSection?.querySelector("[data-section-urgency]")?.getAttribute("data-section-urgency"),
    ).toBe("blocked");
    // Space 1 rolls up blocked > done > working.
    const space1 = host.querySelector('[data-sidebar-space="space-1"]');
    expect(space1?.getAttribute("data-space-urgency")).toBe("blocked");
    // Space 2 rolls up done when collapsed.
    const space2 = host.querySelector('[data-sidebar-space="space-2"]');
    expect(space2?.getAttribute("data-space-urgency")).toBe("done");
    expect(space2?.querySelector("[data-space-urgency='done']")).toBeTruthy();

    // Expand sec-parent and space-2 to confirm Done badges render on the bot rows.
    act(() => {
      root.render(
        <I18nProvider i18n={i18n}>
          <SidebarRoster
            inbox={{ options: [], selected: undefined, labels: new Map(), spaces: [] }}
            setFilter={() => undefined}
            sidebarGroups={groups}
            collapsedSidebarSections={new Set()}
            bootstrapMe={{ spaceId: "space-1" }}
            botSections={spaces[0]!.botSections}
            spaces={spaces}
            rosterDropKey={null}
            setRosterDropKey={() => undefined}
            rosterDropAction={() => null}
            applyRosterDrop={() => undefined}
            openSpaceChat={() => undefined}
            openSpaceSettings={() => undefined}
            setRenameSectionTarget={() => undefined}
            setDeleteSectionTarget={() => undefined}
            toggleSidebarSection={() => undefined}
            inGroup={false}
            active={undefined}
            activeGroup={undefined}
            botsSidebarDensity="comfortable"
            dismissedRunErrorIds={new Set()}
            displayedRunError={null}
            draggedBotId={null}
            setDraggedBotId={() => undefined}
            chatMenu={{ menu: null, setMenu: () => undefined, content: null, has: () => false }}
            reorderRosterBot={() => undefined}
            activeSnapshot={null}
          />
        </I18nProvider>,
      );
    });

    const scoutRow = host.querySelector('[data-roster-bot-id="b-done"]');
    expect(scoutRow?.getAttribute("data-roster-urgency")).toBe("done");
    expect(scoutRow?.querySelector("[data-roster-done-badge]")?.textContent).toBe("Done");
    expect(scoutRow?.querySelector("[data-roster-done-dot]")).toBeTruthy();
  });
});
