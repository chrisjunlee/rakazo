import { useLingui } from "@lingui/react/macro";
import type { Bot, BotSection, Group, Space, SpaceBot, SpaceGroup } from "@rakazo/contracts";
import { chatSnoozed, chatWoke } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging/best-effort";
import { ContextMenu, toast } from "@rakazo/ui-web";
import type { ComponentProps, Dispatch, ReactNode, SetStateAction } from "react";
import { Suspense, useCallback, useEffect, useState } from "react";
import { lazyOverlay } from "../../../components/ErrorBoundary";
import { downloadArtifactBytes } from "../../../lib/pages/artifact-open";
import type { createSpaceRpc } from "../../../lib/query/rpc";
import { rpcForSpace } from "../../../lib/query/rpc";
import { errorText } from "../../../lib/query/user-error";
import type { PendingVpnChoice } from "../computer-vpn-control";
import { resolveBotVpnDisplay } from "../computer-vpn-control";
import type { ShellDialogsState } from "../shell-dialogs";
import type { BulkBotTarget } from "../sidebar/bulk-bot-actions";
import { runBulkBots } from "../sidebar/bulk-bot-actions";
import type { BulkDialogState } from "../sidebar/bulk-bot-dialogs";
import type { SnoozeChat } from "../sidebar/use-chat-snooze";
import type { ComputerVpnController } from "../use-computer-vpn";
import type { useChatRead } from "./use-chat-read";

const BotContextMenu = lazyOverlay(() =>
  import("./bot-context-menu").then((module) => module.BotContextMenu),
);
const BulkBotContextMenu = lazyOverlay(() =>
  import("../sidebar/bulk-bot-context-menu").then((module) => module.BulkBotContextMenu),
);

type ChatRead = ReturnType<typeof useChatRead>;
type MenuBot = SpaceBot;
type MenuGroup = SpaceGroup;

export type ChatMenuTarget = { kind: "bot" | "group"; id: string };

/** Which chat's right-click menu is open, shared by the roster and search results. */
export type ChatMenuState = {
  menu: ChatMenuTarget | null;
  setMenu: Dispatch<SetStateAction<ChatMenuTarget | null>>;
  content: ReactNode;
  /** Whether the menu can act on this chat. */
  has: (target: ChatMenuTarget) => boolean;
};

function findMenuBot(
  bots: readonly Bot[],
  spaces: readonly Space[],
  id: string,
): MenuBot | undefined {
  const local = bots.find((item) => item.id === id);
  if (local) return local;
  for (const space of spaces) {
    const match = space.bots.find((item) => item.id === id);
    if (match) return match;
  }
  return undefined;
}

function findMenuGroup(
  groups: readonly Group[],
  spaces: readonly Space[],
  id: string,
): MenuGroup | undefined {
  const local = groups.find((item) => item.id === id);
  if (local) return local;
  for (const space of spaces) {
    const match = space.groups.find((item) => item.id === id);
    if (match) return match;
  }
  return undefined;
}

/** The shared chat menu's state, and the menu for whichever roster chat it is open on. */
export function useChatMenu({
  bots,
  groups,
  bulkBots = [],
  spaces = [],
  sections,
  spaceId,
  ...menuProps
}: {
  bots: Bot[];
  groups: Group[];
  bulkBots?: BulkBotTarget[];
  spaces?: Space[];
  sections: BotSection[];
  spaceId: string | undefined;
} & Omit<
  ComponentProps<typeof ChatContextMenu>,
  "bot" | "group" | "sections" | "spaceId" | "onClose" | "bulkBots"
>): ChatMenuState {
  const [menu, setMenu] = useState<ChatMenuTarget | null>(null);
  const close = useCallback(() => setMenu(null), []);
  const bot =
    menu?.kind === "bot"
      ? (findMenuBot(bots, spaces, menu.id) ?? bulkBots.find((item) => item.id === menu.id))
      : undefined;
  const group = menu?.kind === "group" ? findMenuGroup(groups, spaces, menu.id) : undefined;
  const chatSpaceId =
    (bot && "spaceId" in bot ? bot.spaceId : undefined) ?? group?.spaceId ?? spaceId;
  const chatSections =
    chatSpaceId && chatSpaceId !== spaceId
      ? (spaces.find((space) => space.id === chatSpaceId)?.botSections ?? [])
      : sections;
  return {
    menu,
    setMenu,
    content:
      bot || group ? (
        <ChatContextMenu
          {...menuProps}
          bot={bot}
          group={group}
          bulkBots={bulkBots}
          sections={chatSections}
          spaceId={spaceId}
          onClose={close}
        />
      ) : null,
    // Search can list a chat the roster doesn't hold; it has no menu to show.
    has: (target) =>
      target.kind === "bot"
        ? Boolean(findMenuBot(bots, spaces, target.id)) ||
          bulkBots.some((item) => item.id === target.id)
        : Boolean(findMenuGroup(groups, spaces, target.id)),
  };
}

/** Opens the shared chat menu when its trigger child is right-clicked. */
export function ChatMenu({
  target,
  state,
  disabled,
  children,
}: {
  target: ChatMenuTarget;
  state: ChatMenuState;
  disabled?: boolean;
  children: ReactNode;
}) {
  const { menu, setMenu, content } = state;
  const { kind, id } = target;
  const open = menu?.kind === kind && menu.id === id;
  // The menu doesn't report closing when it unmounts open, such as when new search results
  // replace this row; release it so it can't reopen on its own later.
  useEffect(() => {
    if (!open) return;
    return () =>
      setMenu((current) => (current?.kind === kind && current.id === id ? null : current));
  }, [open, kind, id, setMenu]);
  return (
    <ContextMenu
      disabled={disabled}
      open={open}
      // A sibling row's menu may already own the state; only clear our own.
      onOpenChange={(next) =>
        setMenu((current) =>
          next ? { kind, id } : current?.kind === kind && current.id === id ? null : current,
        )
      }
    >
      {children}
      {open ? <Suspense fallback={null}>{content}</Suspense> : null}
    </ContextMenu>
  );
}

/** The right-click menu for a bot or group in the roster or search results. */
export function ChatContextMenu({
  rpc,
  bot,
  group,
  bulkBots = [],
  onOpenBulkDialog,
  sections,
  spaceId,
  setSpaces,
  onClose,
  refreshBots,
  read,
  snooze,
  dialogs,
  openChatSettings,
  openSpaceChat,
  vpn,
  onTeamVpnConfirm,
}: {
  rpc: ReturnType<typeof createSpaceRpc>;
  bot: MenuBot | BulkBotTarget | undefined;
  group: MenuGroup | undefined;
  bulkBots?: BulkBotTarget[];
  onOpenBulkDialog?: (dialog: NonNullable<BulkDialogState>) => void;
  sections: BotSection[];
  spaceId: string | undefined;
  setSpaces: Dispatch<SetStateAction<Space[]>>;
  onClose: () => void;
  refreshBots: (includeArchived?: boolean) => Promise<void>;
  read: Pick<ChatRead, "markBotRead" | "markBotUnread" | "toggleGroupUnread">;
  snooze: SnoozeChat;
  dialogs: ShellDialogsState;
  openChatSettings: (kind: "bot" | "group", id: string, spaceId?: string) => void;
  openSpaceChat: (spaceId: string, path: string) => void;
  vpn?: ComputerVpnController;
  onTeamVpnConfirm?: (choice: PendingVpnChoice) => void;
}) {
  const { t } = useLingui();
  if (bot && bulkBots.length >= 1 && bulkBots.some((item) => item.id === bot.id)) {
    const runQuickBulk = (
      label: string,
      targets: readonly BulkBotTarget[],
      action: (target: BulkBotTarget) => Promise<unknown>,
      refresh = true,
    ) => {
      onClose();
      if (targets.length === 0) return;
      void runBulkBots(targets, action, undefined, label).then(async (outcome) => {
        if (refresh) await bestEffort("refresh bots after bulk action", refreshBots());
        if (outcome.failed.length > 0) {
          const names = outcome.failed.map((item) => item.bot.name).join(", ");
          toast.error(`${label} failed for ${names}.`);
        }
      });
    };
    return (
      <BulkBotContextMenu
        bots={bulkBots}
        sections={sections}
        activeSpaceId={spaceId}
        onClose={onClose}
        onChangeModel={() => {
          onClose();
          onOpenBulkDialog?.({ kind: "model", bots: bulkBots });
        }}
        onSendPrompt={() => {
          onClose();
          onOpenBulkDialog?.({ kind: "prompt", bots: bulkBots });
        }}
        onTogglePinned={(pinned) =>
          runQuickBulk(
            "Pin update",
            bulkBots.filter((target) => target.pinned !== pinned),
            (target) =>
              rpc.bots.update(
                { botId: target.id, pinned },
                { context: { spaceId: target.spaceId } },
              ),
          )
        }
        onMoveToSection={(sectionId) =>
          runQuickBulk(
            "Move to section",
            bulkBots.filter((target) => target.sectionId !== sectionId),
            (target) =>
              rpc.bots.update(
                { botId: target.id, sectionId },
                { context: { spaceId: target.spaceId } },
              ),
          )
        }
        onToggleUnread={(unread) => {
          const targets = bulkBots.filter((target) => Boolean(target.unread) !== unread);
          const hasOtherSpace = targets.some((target) => target.spaceId !== spaceId);
          runQuickBulk(
            unread ? "Mark as unread" : "Mark as read",
            targets,
            (target) => {
              if (target.spaceId === spaceId) {
                return unread ? read.markBotUnread(target.id) : read.markBotRead(target.id);
              }
              return unread
                ? rpc.threads.markUnread(
                    { botId: target.id },
                    { context: { spaceId: target.spaceId } },
                  )
                : rpc.threads.markRead(
                    { botId: target.id },
                    { context: { spaceId: target.spaceId } },
                  );
            },
            hasOtherSpace,
          );
        }}
        onArchive={() => {
          onClose();
          onOpenBulkDialog?.({ kind: "archive", bots: bulkBots });
        }}
        onDelete={() => {
          onClose();
          onOpenBulkDialog?.({ kind: "delete", bots: bulkBots });
        }}
      />
    );
  }
  const singleBot = bot && "spaceId" in bot ? (bot as MenuBot) : undefined;
  const chat = singleBot ?? group;
  if (!chat) return null;
  const inCurrentSpace = !spaceId || chat.spaceId === spaceId;
  const client = inCurrentSpace ? rpc : rpcForSpace(chat.spaceId);
  const target = singleBot
    ? { kind: "bot" as const, chat: singleBot }
    : { kind: "group" as const, chat: group! };
  const botVpn =
    singleBot && vpn?.overview?.supported ? vpn.overview.bots[singleBot.id] : undefined;
  const vpnDisplay = botVpn ? resolveBotVpnDisplay(botVpn, vpn?.overview ?? null) : null;
  const vpnMenu =
    singleBot && botVpn && vpnDisplay && vpn?.overview
      ? {
          currentCode: vpnDisplay.countryCode,
          currentProfile: botVpn.vpnProfile,
          locked: botVpn.vpnLocked,
          hostCountry: vpn.overview.hostCountry,
          profiles: vpn.overview.profiles,
          onSelectProfile: (profile: string | null, label: string) => {
            onClose();
            if (botVpn.computerMode === "team" && profile !== null && onTeamVpnConfirm) {
              onTeamVpnConfirm({
                botId: singleBot.id,
                botName: singleBot.name,
                profile,
                locked: botVpn.vpnLocked,
                label,
              });
              return;
            }
            void vpn.setBotVpn({
              botId: singleBot.id,
              profile,
              locked: profile ? botVpn.vpnLocked : false,
            });
          },
          onToggleLock: (locked: boolean) => {
            onClose();
            if (!botVpn.vpnProfile) return;
            if (botVpn.computerMode === "team" && locked && onTeamVpnConfirm) {
              const prof = vpn.overview?.profiles.find((p) => p.id === botVpn.vpnProfile);
              onTeamVpnConfirm({
                botId: singleBot.id,
                botName: singleBot.name,
                profile: botVpn.vpnProfile,
                locked: true,
                label: prof ? `${prof.countryName} (${prof.serverLabel})` : botVpn.vpnProfile,
              });
              return;
            }
            void vpn.setBotVpn({
              botId: singleBot.id,
              profile: botVpn.vpnProfile,
              locked,
            });
          },
        }
      : undefined;
  return (
    <BotContextMenu
      bot={chat}
      onClose={onClose}
      sections={sections}
      vpnMenu={vpnMenu}
      onTogglePinned={() => {
        onClose();
        const request = singleBot
          ? client.bots.update({ botId: singleBot.id, pinned: !singleBot.pinned })
          : client.groups.update({
              groupId: group!.id,
              pinned: !group!.pinned,
            });
        void request.then(() => refreshBots());
      }}
      onToggleUnread={() => {
        const unread = !chat.unread;
        onClose();
        if (inCurrentSpace) {
          if (singleBot) {
            const request = unread
              ? read.markBotUnread(singleBot.id)
              : read.markBotRead(singleBot.id);
            void request.catch(() => undefined);
          } else {
            read.toggleGroupUnread(group!.id, unread);
          }
          return;
        }
        const rpcTarget = singleBot ? { botId: singleBot.id } : { groupId: group!.id };
        const request = unread
          ? client.threads.markUnread(rpcTarget)
          : client.threads.markRead(rpcTarget);
        void bestEffort(
          "toggle chat unread",
          request.then(() => {
            const now = Date.now();
            const apply = <
              T extends { id: string; unread?: boolean; snoozedUntil?: string | null },
            >(
              items: T[],
            ) =>
              items.map((item) =>
                item.id !== chat.id
                  ? item
                  : {
                      ...item,
                      unread,
                      ...(!unread && chatWoke(item, now) ? { snoozedUntil: null } : {}),
                    },
              );
            setSpaces((current) =>
              current.map((space) =>
                space.id !== chat.spaceId
                  ? space
                  : bot
                    ? { ...space, bots: apply(space.bots) }
                    : { ...space, groups: apply(space.groups) },
              ),
            );
            void bestEffort("refresh bots after toggling unread", refreshBots());
          }),
        );
      }}
      snoozed={chatSnoozed({ snoozedUntil: chat.snoozedUntil }, Date.now())}
      onSnooze={(until) => {
        onClose();
        snooze({ kind: target.kind, ...chat }, until);
      }}
      onMoveToSection={(sectionId) => {
        onClose();
        if (sectionId === chat.sectionId) return;
        const request = singleBot
          ? client.bots.update({ botId: singleBot.id, sectionId })
          : client.groups.update({ groupId: group!.id, sectionId });
        void request.then(() => refreshBots());
      }}
      onCreateSection={() => {
        dialogs.setNewSectionTarget(target);
        onClose();
      }}
      onRenameSection={(sectionId) => {
        const section = sections.find((item) => item.id === sectionId);
        if (section) dialogs.setRenameSectionTarget({ section, spaceId: chat.spaceId });
        onClose();
      }}
      onRename={() => {
        dialogs.setRenameTarget(target);
        onClose();
      }}
      onEdit={() => {
        openChatSettings(singleBot ? "bot" : "group", chat.id, chat.spaceId);
        onClose();
      }}
      onDuplicate={() => {
        onClose();
        const request = singleBot
          ? client.bots.duplicate({ botId: singleBot.id })
          : client.groups.duplicate({ groupId: group!.id });
        void request.then(async (copy) => {
          await refreshBots();
          openSpaceChat(chat.spaceId, singleBot ? `/app/${copy.id}` : `/app/g/${copy.id}`);
        });
      }}
      onExportChat={() => {
        onClose();
        const toastId = toast.loading(t`Exporting chat…`);
        client.threads
          .exportMarkdown(singleBot ? { botId: singleBot.id } : { groupId: group!.id })
          .then(({ fileName, markdown }) => {
            toast.dismiss(toastId);
            downloadArtifactBytes(
              fileName,
              "text/markdown;charset=utf-8",
              new TextEncoder().encode(markdown),
            );
          })
          .catch((error: unknown) =>
            toast.error(errorText(error, t`Could not export chat`), { id: toastId }),
          );
      }}
      onClear={
        !singleBot || singleBot.conversationMode === "private" || (singleBot.canEdit ?? true)
          ? () => {
              dialogs.setClearTarget(target);
              onClose();
            }
          : undefined
      }
      onArchive={
        !singleBot || (singleBot.canManageAccess ?? true)
          ? () => {
              onClose();
              const request = singleBot
                ? client.bots.archive({ botId: singleBot.id })
                : client.groups.archive({ groupId: group!.id });
              void request.then(() => refreshBots(true));
            }
          : undefined
      }
      onDelete={
        !singleBot || (singleBot.canManageAccess ?? true)
          ? () => {
              if (singleBot) dialogs.setDeleteTarget(singleBot);
              else dialogs.setDeleteGroupTarget(group!);
              onClose();
            }
          : undefined
      }
    />
  );
}
