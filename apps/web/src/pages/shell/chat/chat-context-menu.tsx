import { useLingui } from "@lingui/react/macro";
import type { Bot, BotSection, Group } from "@rakazo/contracts";
import { chatSnoozed } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging/best-effort";
import { ContextMenu, toast } from "@rakazo/ui-web";
import type { ComponentProps, Dispatch, ReactNode, SetStateAction } from "react";
import { Suspense, useCallback, useEffect, useState } from "react";
import { lazyOverlay } from "../../../components/ErrorBoundary";
import { downloadArtifactBytes } from "../../../lib/pages/artifact-open";
import type { createSpaceRpc } from "../../../lib/query/rpc";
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

export type ChatMenuTarget = { kind: "bot" | "group"; id: string };

/** Which chat's right-click menu is open, shared by the roster and search results. */
export type ChatMenuState = {
  menu: ChatMenuTarget | null;
  setMenu: Dispatch<SetStateAction<ChatMenuTarget | null>>;
  content: ReactNode;
  /** Whether the menu can act on this chat. */
  has: (target: ChatMenuTarget) => boolean;
};

/** The shared chat menu's state, and the menu for whichever roster chat it is open on. */
export function useChatMenu({
  bots,
  groups,
  bulkBots = [],
  ...menuProps
}: {
  bots: Bot[];
  groups: Group[];
  bulkBots?: BulkBotTarget[];
} & Omit<
  ComponentProps<typeof ChatContextMenu>,
  "bot" | "group" | "onClose" | "bulkBots"
>): ChatMenuState {
  const [menu, setMenu] = useState<ChatMenuTarget | null>(null);
  const close = useCallback(() => setMenu(null), []);
  const bot =
    menu?.kind === "bot"
      ? (bots.find((item) => item.id === menu.id) ?? bulkBots.find((item) => item.id === menu.id))
      : undefined;
  const group = menu?.kind === "group" ? groups.find((item) => item.id === menu.id) : undefined;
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
          onClose={close}
        />
      ) : null,
    // Search can list a chat the roster doesn't hold; it has no menu to show.
    has: (target) =>
      target.kind === "bot"
        ? bots.some((item) => item.id === target.id) ||
          bulkBots.some((item) => item.id === target.id)
        : groups.some((item) => item.id === target.id),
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
  onClose,
  refreshBots,
  read,
  snooze,
  dialogs,
  openChatSettings,
  navigate,
  vpn,
  onTeamVpnConfirm,
}: {
  rpc: ReturnType<typeof createSpaceRpc>;
  bot: BulkBotTarget | undefined;
  group: Group | undefined;
  bulkBots?: BulkBotTarget[];
  onOpenBulkDialog?: (dialog: NonNullable<BulkDialogState>) => void;
  sections: BotSection[];
  spaceId: string | undefined;
  onClose: () => void;
  refreshBots: (includeArchived?: boolean) => Promise<void>;
  read: Pick<ChatRead, "markBotRead" | "markBotUnread" | "toggleGroupUnread">;
  snooze: SnoozeChat;
  dialogs: ShellDialogsState;
  openChatSettings: (kind: "bot" | "group", id: string) => void;
  navigate: (path: string) => void;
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
  const singleBot = bot && "archivedAt" in bot ? (bot as Bot) : undefined;
  const chat = singleBot ?? group;
  if (!chat) return null;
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
          ? rpc.bots.update({ botId: singleBot.id, pinned: !singleBot.pinned })
          : rpc.groups.update({
              groupId: group!.id,
              pinned: !group!.pinned,
            });
        void request.then(() => refreshBots());
      }}
      onToggleUnread={() => {
        const unread = !chat.unread;
        onClose();
        if (singleBot) {
          const request = unread
            ? read.markBotUnread(singleBot.id)
            : read.markBotRead(singleBot.id);
          void request.catch(() => undefined);
        } else {
          read.toggleGroupUnread(group!.id, unread);
        }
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
          ? rpc.bots.update({ botId: singleBot.id, sectionId })
          : rpc.groups.update({ groupId: group!.id, sectionId });
        void request.then(() => refreshBots());
      }}
      onCreateSection={() => {
        dialogs.setNewSectionTarget(target);
        onClose();
      }}
      onRenameSection={(sectionId) => {
        const section = sections.find((item) => item.id === sectionId);
        if (section && spaceId) dialogs.setRenameSectionTarget({ section, spaceId });
        onClose();
      }}
      onRename={() => {
        dialogs.setRenameTarget(target);
        onClose();
      }}
      onEdit={() => {
        openChatSettings(singleBot ? "bot" : "group", chat.id);
        onClose();
      }}
      onDuplicate={() => {
        onClose();
        const request = singleBot
          ? rpc.bots.duplicate({ botId: singleBot.id })
          : rpc.groups.duplicate({ groupId: group!.id });
        void request.then(async (copy) => {
          await refreshBots();
          navigate(singleBot ? `/app/${copy.id}` : `/app/g/${copy.id}`);
        });
      }}
      onExportChat={() => {
        onClose();
        const toastId = toast.loading(t`Exporting chat…`);
        rpc.threads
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
      onClear={() => {
        dialogs.setClearTarget(target);
        onClose();
      }}
      onArchive={() => {
        onClose();
        const request = singleBot
          ? rpc.bots.archive({ botId: singleBot.id })
          : rpc.groups.archive({ groupId: group!.id });
        void request.then(() => refreshBots(true));
      }}
      onDelete={() => {
        if (singleBot) dialogs.setDeleteTarget(singleBot);
        else dialogs.setDeleteGroupTarget(group!);
        onClose();
      }}
    />
  );
}
