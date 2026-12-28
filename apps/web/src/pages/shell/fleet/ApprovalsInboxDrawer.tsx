import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  toast,
} from "@rakazo/ui-web";
import {
  Bell,
  Check,
  CheckCheck,
  Globe,
  Hand,
  HelpCircle,
  Lock,
  MessageSquare,
  RefreshCw,
  ShieldCheck,
  X,
} from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { useEventListener } from "../../../lib/use-event-listener";
import { isEditableTarget } from "../shell-shortcuts";
import type { FleetInboxItem, FleetInboxKind, FleetInboxRisk } from "./fleet-api";
import { resolveFleetInboxItems } from "./fleet-api";

export { useFleetInbox } from "./use-fleet-inbox";

function kindBadge(item: FleetInboxItem): {
  label: string;
  icon: typeof ShieldCheck;
  tone: string;
} {
  if (item.isSecret) {
    return {
      label: "Secret Request",
      icon: Lock,
      tone: "bg-amber-500/15 text-amber-500 ring-1 ring-amber-500/30",
    };
  }
  const kind: FleetInboxKind = item.kind;
  switch (kind) {
    case "captcha_takeover":
      return {
        label: "CAPTCHA / Login Takeover",
        icon: Hand,
        tone: "bg-rose-500/15 text-rose-500 ring-1 ring-rose-500/30",
      };
    case "vpn_switch":
      return {
        label: "VPN Switch Prompt",
        icon: Globe,
        tone: "bg-cyan-500/15 text-cyan-500 ring-1 ring-cyan-500/30",
      };
    case "tool_question":
      return {
        label: "Tool Question",
        icon: HelpCircle,
        tone: "bg-amber-500/15 text-amber-500 ring-1 ring-amber-500/30",
      };
    default:
      return {
        label: "Approval",
        icon: ShieldCheck,
        tone: "bg-primary/15 text-primary ring-1 ring-primary/30",
      };
  }
}

function riskBadge(risk: FleetInboxRisk): string {
  if (risk === "high") return "bg-rose-500/15 text-rose-500";
  if (risk === "medium") return "bg-amber-500/15 text-amber-500";
  return "bg-emerald-500/15 text-emerald-500";
}

/**
 * Unified "Needs You" Approvals, Tool Questions, CAPTCHA Takeover, and optional VPN Triage Inbox.
 * Supports keyboard shortcuts: J/K select, Enter open chat, A approve, D deny, T jump to bot takeover.
 */
export function ApprovalsInboxDrawer({
  open,
  onOpenChange,
  items,
  loading,
  onRefresh,
  onItemsResolved,
  onJumpToChat,
  onTakeoverBot,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: readonly FleetInboxItem[];
  loading: boolean;
  onRefresh: () => Promise<void>;
  onItemsResolved: (resolvedIds: readonly string[]) => void;
  onJumpToChat: (botId: string, spaceId?: string, groupId?: string, messageId?: string) => void;
  onTakeoverBot: (botId: string, spaceId?: string) => void;
}) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [resolving, setResolving] = useState(false);

  const clampedIndex = items.length === 0 ? 0 : Math.min(selectedIndex, items.length - 1);
  const selectedItem = items[clampedIndex] ?? null;

  const lowRiskItems = useMemo(
    () =>
      items.filter(
        (item) => item.risk === "low" && item.kind !== "captcha_takeover" && !item.isSecret,
      ),
    [items],
  );

  const openItemChat = useCallback(
    (item: FleetInboxItem) => {
      if (!item.botId && !item.groupId) return;
      onOpenChange(false);
      onJumpToChat(item.botId, item.spaceId, item.groupId, item.messageId);
    },
    [onJumpToChat, onOpenChange],
  );

  const resolveBatch = useCallback(
    async (targets: readonly FleetInboxItem[], decision: "approve" | "deny") => {
      if (targets.length === 0 || resolving) return;
      setResolving(true);
      try {
        const result = await resolveFleetInboxItems(
          targets.map((item) => ({
            id: item.id,
            botId: item.botId || undefined,
            spaceId: item.spaceId,
            threadId: item.threadId,
            kind: item.kind,
            decision,
            runId: item.runId,
            messageId: item.messageId,
            promptId: item.promptId,
          })),
        );
        if (result.resolvedIds.length > 0) {
          onItemsResolved(result.resolvedIds);
          const dismissed = decision === "deny" && targets.every((item) => item.isSecret);
          toast.success(
            decision === "approve"
              ? `Approved ${result.resolvedIds.length} item${result.resolvedIds.length === 1 ? "" : "s"}.`
              : dismissed
                ? `Dismissed ${result.resolvedIds.length} item${result.resolvedIds.length === 1 ? "" : "s"}.`
                : `Denied ${result.resolvedIds.length} item${result.resolvedIds.length === 1 ? "" : "s"}.`,
          );
        }
        if (result.failedIds.length > 0) {
          const detail = result.failedErrors[0];
          toast.error(
            detail
              ? `Failed to resolve ${result.failedIds.length} item(s): ${detail}`
              : `Failed to resolve ${result.failedIds.length} item(s).`,
          );
        }
        await onRefresh();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Could not resolve inbox item");
      } finally {
        setResolving(false);
      }
    },
    [onItemsResolved, onRefresh, resolving],
  );

  useEventListener(open ? window : null, "keydown", (event) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    if (isEditableTarget(event.target)) return;
    const key = event.key.toLowerCase();
    if (key === "j" || event.key === "ArrowDown") {
      if (items.length === 0) return;
      event.preventDefault();
      setSelectedIndex((prev) => Math.min(items.length - 1, prev + 1));
    } else if (key === "k" || event.key === "ArrowUp") {
      if (items.length === 0) return;
      event.preventDefault();
      setSelectedIndex((prev) => Math.max(0, prev - 1));
    } else if (key === "a" && selectedItem && !selectedItem.isSecret) {
      event.preventDefault();
      void resolveBatch([selectedItem], "approve");
    } else if (key === "d" && selectedItem) {
      event.preventDefault();
      void resolveBatch([selectedItem], "deny");
    } else if (key === "t" && selectedItem?.botId) {
      event.preventDefault();
      onOpenChange(false);
      onTakeoverBot(selectedItem.botId, selectedItem.spaceId);
    } else if (
      event.key === "Enter" &&
      selectedItem &&
      (selectedItem.botId || selectedItem.groupId) &&
      !(event.target instanceof Element && event.target.closest("button, a, [role='button']"))
    ) {
      event.preventDefault();
      openItemChat(selectedItem);
    }
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="approvals-inbox-drawer"
        className="flex max-h-[88vh] flex-col overflow-hidden sm:max-w-3xl"
      >
        <DialogHeader>
          <div className="flex flex-wrap items-center justify-between gap-2 pe-6">
            <div>
              <DialogTitle className="flex items-center gap-2">
                <Bell size={18} className="text-amber-500" aria-hidden="true" />
                <span>Needs You Inbox</span>
                {items.length > 0 ? (
                  <span className="rounded-full bg-amber-500/20 px-2 py-0.5 text-label font-semibold text-amber-500 tabular-nums">
                    {items.length}
                  </span>
                ) : null}
              </DialogTitle>
              <DialogDescription>
                Triage pending approvals, tool questions, CAPTCHA takeovers, and VPN prompts across
                all bots.
              </DialogDescription>
            </div>
            <div className="flex items-center gap-1.5">
              {lowRiskItems.length > 0 ? (
                <Button
                  type="button"
                  size="sm"
                  disabled={resolving}
                  data-testid="approve-all-low-risk-btn"
                  onClick={() => void resolveBatch(lowRiskItems, "approve")}
                >
                  <CheckCheck size={14} aria-hidden="true" />
                  <span>Approve All Low-Risk ({lowRiskItems.length})</span>
                </Button>
              ) : null}
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                disabled={loading}
                aria-label="Refresh inbox"
                onClick={() => void onRefresh()}
              >
                <RefreshCw
                  size={14}
                  className={loading ? "animate-spin" : undefined}
                  aria-hidden="true"
                />
              </Button>
            </div>
          </div>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-muted/50 px-3 py-1.5 text-caption text-muted-foreground">
          <span>Shortcuts:</span>
          <kbd className="rounded bg-background px-1.5 py-0.5 font-mono text-caption ring-1 ring-border">
            J / K
          </kbd>
          <span>Select</span>
          <kbd className="rounded bg-background px-1.5 py-0.5 font-mono text-caption ring-1 ring-border">
            Enter
          </kbd>
          <span>Open chat</span>
          <kbd className="rounded bg-background px-1.5 py-0.5 font-mono text-caption ring-1 ring-border">
            A
          </kbd>
          <span>Approve</span>
          <kbd className="rounded bg-background px-1.5 py-0.5 font-mono text-caption ring-1 ring-border">
            D
          </kbd>
          <span>Deny</span>
          <kbd className="rounded bg-background px-1.5 py-0.5 font-mono text-caption ring-1 ring-border">
            T
          </kbd>
          <span>Jump to Takeover</span>
        </div>

        <div className="rk-scroll min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">
          {items.length === 0 ? (
            <div className="grid place-items-center rounded-xl border border-dashed border-border py-14 text-center">
              <div className="space-y-1">
                <p className="text-body font-medium text-foreground">All clear</p>
                <p className="text-body-sm text-muted-foreground">
                  No bots are waiting for approval, CAPTCHA takeover, or VPN intervention.
                </p>
              </div>
            </div>
          ) : (
            items.map((item, index) => {
              const selected = index === clampedIndex;
              const badge = kindBadge(item);
              const Icon = badge.icon;
              const canOpenChat = Boolean(item.botId || item.groupId);
              return (
                <div
                  key={item.id}
                  data-testid={`inbox-item-${item.id}`}
                  className={`relative rounded-xl border p-3 transition-colors ${
                    selected
                      ? `border-primary bg-primary/5 ring-1 ring-primary/30 ${
                          canOpenChat ? "hover:bg-primary/10" : ""
                        }`
                      : "border-border bg-card hover:border-border/90 hover:bg-muted/30"
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <button
                      type="button"
                      data-testid={`inbox-item-open-${item.id}`}
                      title={canOpenChat ? "Open chat" : undefined}
                      onClick={() => {
                        setSelectedIndex(index);
                        if (canOpenChat) openItemChat(item);
                      }}
                      className={`min-w-0 flex-1 space-y-1 text-left outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-ring ${
                        canOpenChat ? "cursor-pointer" : ""
                      }`}
                    >
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-caption font-medium ${badge.tone}`}
                        >
                          <Icon size={11} aria-hidden="true" />
                          <span>{badge.label}</span>
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-caption font-semibold uppercase ${riskBadge(item.risk)}`}
                        >
                          {item.risk} risk
                        </span>
                        <span className="text-label font-semibold text-foreground">
                          {item.botName}
                        </span>
                        {item.spaceName ? (
                          <span className="rounded bg-muted px-1.5 py-0.5 text-caption text-muted-foreground">
                            {item.spaceName}
                          </span>
                        ) : null}
                      </div>
                      <div className="text-body-sm font-medium text-foreground">{item.title}</div>
                      {item.detail ? (
                        <p className="line-clamp-3 whitespace-pre-wrap text-label text-muted-foreground">
                          {item.detail}
                        </p>
                      ) : null}
                    </button>
                    <div className="relative z-10 flex shrink-0 items-center gap-1">
                      {canOpenChat ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          data-testid={`inbox-item-chat-${item.id}`}
                          title="Jump to Chat"
                          onClick={(event) => {
                            event.stopPropagation();
                            openItemChat(item);
                          }}
                        >
                          <MessageSquare size={12} aria-hidden="true" />
                          <span>Chat</span>
                        </Button>
                      ) : null}
                      {item.botId ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={(event) => {
                            event.stopPropagation();
                            onOpenChange(false);
                            onTakeoverBot(item.botId, item.spaceId);
                          }}
                        >
                          <Hand size={12} aria-hidden="true" />
                          <span>Takeover</span>
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={resolving}
                        onClick={(event) => {
                          event.stopPropagation();
                          void resolveBatch([item], "deny");
                        }}
                        className="text-rose-500 hover:text-rose-500"
                      >
                        <X size={12} aria-hidden="true" />
                        <span>{item.isSecret ? "Dismiss" : "Deny"}</span>
                      </Button>
                      {!item.isSecret ? (
                        <Button
                          type="button"
                          size="xs"
                          disabled={resolving}
                          onClick={(event) => {
                            event.stopPropagation();
                            void resolveBatch([item], "approve");
                          }}
                        >
                          <Check size={12} aria-hidden="true" />
                          <span>Approve</span>
                        </Button>
                      ) : null}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
