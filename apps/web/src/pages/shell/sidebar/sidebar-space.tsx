import { useLingui } from "@lingui/react/macro";
import { Button, Collapsible, CollapsibleContent, CollapsibleTrigger } from "@rakazo/ui-web";
import { ChevronDown, Globe, Lock, Settings, Users } from "lucide-react";
import type { ReactNode } from "react";
import { IconTooltip } from "../../../components/IconTooltip";
import { type AgentUrgency, rollupUrgency, urgencyRollupCount } from "../../../lib/chat/urgency";
import { SidebarUrgencyPill, useUrgencyAriaLabel } from "./sidebar-urgency-pill";

export function SidebarSpace({
  spaceId,
  name,
  hasGuests,
  shared,
  empty,
  collapsed,
  urgency = "idle",
  urgencyCount = 0,
  onToggle,
  onOpen,
  onSettings,
  children,
}: {
  spaceId: string;
  name: string;
  hasGuests: boolean;
  shared: boolean;
  empty: boolean;
  collapsed: boolean;
  urgency?: AgentUrgency;
  urgencyCount?: number;
  onToggle: () => void;
  onOpen: () => void;
  onSettings: () => void;
  children: ReactNode;
}) {
  const { t } = useLingui();
  const label = empty ? t`Open ${name}` : collapsed ? t`Expand ${name}` : t`Collapse ${name}`;
  const settingsLabel = t`Settings for ${name}`;
  const urgencyLabel = useUrgencyAriaLabel(urgency, urgencyCount);
  const SpaceIcon = hasGuests ? Globe : shared ? Users : Lock;
  const heading = (
    <>
      <SpaceIcon size={13} strokeWidth={2} aria-hidden="true" className="shrink-0" />
      <span className={`min-w-0 flex-1 truncate ${empty ? "" : "pe-1"}`}>{name}</span>
      <SidebarUrgencyPill
        scope="space"
        urgency={urgency}
        count={urgencyCount}
        className="group-hover/space:invisible group-has-focus-visible/space:invisible"
      />
      {empty ? null : (
        <ChevronDown
          size={14}
          aria-hidden="true"
          className={`shrink-0 text-muted-foreground motion-safe:transition-transform ${collapsed ? "-rotate-90 rtl:rotate-90" : ""}`}
        />
      )}
    </>
  );
  const triggerProps = {
    className: `col-start-1 row-start-1 flex w-full min-w-0 items-center gap-2 rounded-lg px-2.5 py-1.5 text-start text-body-sm font-semibold text-foreground hover:bg-sidebar-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring ${empty ? "pe-8" : ""}`,
    "aria-label": [label, hasGuests ? t`Shared with guests` : null, urgencyLabel]
      .filter(Boolean)
      .join(", "),
  };
  return (
    <Collapsible
      open={empty || !collapsed}
      onOpenChange={onToggle}
      data-sidebar-space={spaceId}
      data-space-urgency={urgency !== "idle" ? urgency : undefined}
      className="flex flex-col gap-0.5"
    >
      <div className="group/space mt-2 grid rounded-lg">
        {empty ? (
          <button type="button" onClick={onOpen} {...triggerProps}>
            {heading}
          </button>
        ) : (
          <CollapsibleTrigger {...triggerProps}>{heading}</CollapsibleTrigger>
        )}
        <IconTooltip label={settingsLabel}>
          <Button
            variant="ghost"
            size="icon-xs"
            className={`col-start-1 row-start-1 self-center justify-self-end text-muted-foreground group-hover/space:pointer-events-auto group-hover/space:opacity-100 group-has-focus-visible/space:pointer-events-auto group-has-focus-visible/space:opacity-100 [@media(hover:hover)_and_(pointer:fine)]:pointer-events-none [@media(hover:hover)_and_(pointer:fine)]:opacity-0 ${empty ? "me-1" : "me-7"}`}
            aria-label={settingsLabel}
            onClick={onSettings}
          >
            <Settings className="size-3.5" strokeWidth={1.8} aria-hidden="true" />
          </Button>
        </IconTooltip>
      </div>
      <CollapsibleContent className="flex flex-col gap-0.5 ps-2">{children}</CollapsibleContent>
    </Collapsible>
  );
}

type SpaceGroupEntry = {
  spaceId: string;
  spaceName: string;
  hasGuests?: boolean;
  shared?: boolean;
  emptySpaceId?: string;
  bots: readonly unknown[];
};

export function SidebarSpaceGroups<T extends SpaceGroupEntry>({
  sidebarGroups,
  grouped,
  combined,
  searching,
  collapsedSidebarSections,
  toggleSidebarSection,
  openSpaceChat,
  openSpaceSettings,
  renderGroups,
  urgencyForItem,
}: {
  sidebarGroups: T[];
  grouped: boolean;
  combined: (group: T) => boolean;
  searching: boolean;
  collapsedSidebarSections: ReadonlySet<string>;
  toggleSidebarSection: (key: string) => void;
  openSpaceChat: (spaceId: string, path: string) => void;
  openSpaceSettings: (spaceId: string) => void;
  renderGroups: (groups: T[]) => ReactNode;
  urgencyForItem: (item: T["bots"][number]) => AgentUrgency;
}) {
  const spaceGroups = new Map<string, T[]>();
  for (const group of sidebarGroups) {
    if (!grouped || combined(group)) continue;
    const groups = spaceGroups.get(group.spaceId);
    if (groups) groups.push(group);
    else spaceGroups.set(group.spaceId, [group]);
  }
  return (
    <>
      {[...spaceGroups].map(([spaceId, groups]) => {
        const first = groups[0]!;
        const key = `space:${spaceId}`;
        const collapsed = !searching && collapsedSidebarSections.has(key);
        const rollup = rollupUrgency(groups.flatMap((group) => group.bots.map(urgencyForItem)));
        return (
          <SidebarSpace
            key={spaceId}
            spaceId={spaceId}
            name={first.spaceName}
            hasGuests={groups.some((group) => group.hasGuests)}
            shared={Boolean(first.shared)}
            empty={Boolean(first.emptySpaceId)}
            collapsed={collapsed}
            urgency={rollup.urgency}
            urgencyCount={urgencyRollupCount(rollup)}
            onToggle={() => {
              if (!searching) toggleSidebarSection(key);
            }}
            onOpen={() => openSpaceChat(spaceId, "/onboarding")}
            onSettings={() => openSpaceSettings(spaceId)}
          >
            {renderGroups(groups)}
          </SidebarSpace>
        );
      })}
    </>
  );
}
