import { useLingui } from "@lingui/react/macro";
import type { BotSection } from "@rakazo/contracts";
import { orderBotSectionsTree } from "@rakazo/core";
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@rakazo/ui-web";
import { Archive, Bell, BellDot, Cpu, Folder, Pin, Send, Trash2 } from "lucide-react";
import type { BulkBotTarget } from "./bulk-bot-actions";

/** Right-click context menu for bulk-selected bots in the sidebar roster. */
export function BulkBotContextMenu({
  bots,
  sections,
  activeSpaceId,
  onClose: _onClose,
  onChangeModel,
  onSendPrompt,
  onMoveToSection,
  onTogglePinned,
  onToggleUnread,
  onArchive,
  onDelete,
}: {
  bots: readonly BulkBotTarget[];
  sections: readonly BotSection[];
  activeSpaceId?: string;
  /** Required by `lazyOverlay` to dismiss the menu if its lazy chunk fails to load. */
  onClose: () => void;
  onChangeModel: () => void;
  onSendPrompt: () => void;
  onMoveToSection: (sectionId: string | null) => void;
  onTogglePinned: (pinned: boolean) => void;
  onToggleUnread: (unread: boolean) => void;
  onArchive: () => void;
  onDelete: () => void;
}) {
  const { t } = useLingui();
  const count = bots.length;
  const anyUnpinned = bots.some((bot) => !bot.pinned);
  const anyRead = bots.some((bot) => !bot.unread);
  const allActiveSpace =
    Boolean(activeSpaceId) && bots.every((bot) => bot.spaceId === activeSpaceId);
  const canMove =
    allActiveSpace && (sections.length > 0 || bots.some((bot) => bot.sectionId !== null));

  return (
    <ContextMenuContent
      aria-label={t`Bulk actions for ${count} bots`}
      data-testid="bulk-bot-context-menu"
      className="max-h-[min(440px,calc(100vh-16px))] w-[264px] overflow-y-auto"
    >
      <div className="px-2 py-1 text-label font-medium text-muted-foreground">
        {count === 1 ? t`1 bot selected` : t`${count} bots selected`}
      </div>
      <ContextMenuSeparator />
      <ContextMenuItem data-testid="bulk-menu-change-model" onClick={onChangeModel}>
        <Cpu />
        {t`Change Model…`}
      </ContextMenuItem>
      <ContextMenuItem data-testid="bulk-menu-send-prompt" onClick={onSendPrompt}>
        <Send />
        {t`Send Prompt…`}
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem onClick={() => onTogglePinned(anyUnpinned)}>
        <Pin />
        {anyUnpinned ? t`Pin all` : t`Unpin all`}
      </ContextMenuItem>
      {canMove ? (
        <ContextMenuSub>
          <ContextMenuSubTrigger>
            <Folder />
            {t`Move to`}
          </ContextMenuSubTrigger>
          <ContextMenuSubContent className="max-h-[min(420px,calc(100vh-16px))] min-w-[180px] overflow-y-auto">
            {orderBotSectionsTree(sections).map(({ section, depth }) => (
              <ContextMenuItem
                key={section.id}
                style={
                  depth > 0 ? { paddingInlineStart: `${8 + Math.min(depth, 6) * 12}px` } : undefined
                }
                onClick={() => onMoveToSection(section.id)}
              >
                <Folder />
                <span dir="auto">{section.name}</span>
              </ContextMenuItem>
            ))}
            <ContextMenuItem onClick={() => onMoveToSection(null)}>
              <Folder />
              {t`Unassigned`}
            </ContextMenuItem>
          </ContextMenuSubContent>
        </ContextMenuSub>
      ) : null}
      <ContextMenuItem onClick={() => onToggleUnread(anyRead)}>
        {anyRead ? <Bell /> : <BellDot />}
        {anyRead ? t`Mark as Unread` : t`Mark as Read`}
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem data-testid="bulk-menu-archive" onClick={onArchive}>
        <Archive />
        {t`Archive…`}
      </ContextMenuItem>
      <ContextMenuItem variant="destructive" data-testid="bulk-menu-delete" onClick={onDelete}>
        <Trash2 />
        {t`Delete…`}
      </ContextMenuItem>
    </ContextMenuContent>
  );
}
