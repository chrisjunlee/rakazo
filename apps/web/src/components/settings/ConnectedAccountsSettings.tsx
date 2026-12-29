import { Trans, useLingui } from "@lingui/react/macro";
import type {
  ConnectedAccountHealth,
  ConnectedAccountScope,
  ConnectedAccountsOverview,
} from "@rakazo/contracts";
import { Badge, Button, toast } from "@rakazo/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Globe, KeyRound, Link2, RefreshCw, Server, Trash2 } from "lucide-react";
import { useState } from "react";
import { connectMcpOauth } from "../../lib/integrations/mcp-connect";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";
import type { SettingsSection } from "../../pages/shell/shell-overlay-url";
import { ConfirmDialog } from "../ConfirmDialog";
import { SettingsCard, SettingsGroup, SettingsRow } from "./SettingsRows";

type PendingConfirm =
  | { kind: "revoke_connection"; id: string; label: string }
  | { kind: "revoke_mcp"; id: string; label: string }
  | { kind: "clear_browser"; botId: string }
  | null;

type ConnectionItem = ConnectedAccountsOverview["connections"][number];
type McpServerItem = ConnectedAccountsOverview["mcpServers"][number];

function formatTimestamp(iso: string | null): string | null {
  if (!iso) return null;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function healthBadgeVariant(
  health: ConnectedAccountHealth,
): "default" | "secondary" | "destructive" | "outline" {
  switch (health) {
    case "connected":
      return "secondary";
    case "expiring_soon":
    case "pending":
      return "outline";
    case "needs_reauth":
      return "destructive";
    case "disconnected":
      return "outline";
  }
}

export function ConnectedAccountsSettings({
  onSectionChange,
}: {
  onSectionChange: (section: SettingsSection) => void;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();

  const overviewQueryOptions = queries.connections.connectedAccounts.queryOptions({ input: {} });
  const overviewQuery = useQuery({ ...overviewQueryOptions, refetchOnMount: "always" });
  const data: ConnectedAccountsOverview | undefined = overviewQuery.data;

  const [confirm, setConfirm] = useState<PendingConfirm>(null);

  async function refresh() {
    await queryClient.invalidateQueries({ queryKey: overviewQueryOptions.queryKey });
  }

  const reconnectConnection = useSave({
    save: (item: ConnectionItem, rpc) =>
      item.organizationManaged
        ? rpc.connections.reconnectOrganization({ connectionId: item.id })
        : rpc.connections.begin({
            connectorId: item.connectorId,
            provider: item.provider,
            displayName: item.displayName,
            scope: item.scope === "space" ? "space" : "account",
          }),
    onSaved: (result, item) => {
      if (result.authorizationUrl) {
        window.open(result.authorizationUrl, "_blank", "noopener,noreferrer");
        toast.info(t`Continue signing in to ${item.displayName} in the new tab.`);
      } else {
        toast.success(t`Reconnected ${item.displayName}`);
      }
      void refresh();
    },
    onFailed: (error, item) =>
      toast.error(errorText(error, t`Could not reconnect ${item.displayName}`)),
  });

  const reconnectMcp = useSave({
    save: (item: McpServerItem) => connectMcpOauth(item.id),
    onSaved: (outcome, item) => {
      if (outcome === "connected" || outcome === "already_connected") {
        toast.success(t`Reconnected ${item.name}`);
      }
      void refresh();
    },
    onFailed: (error, item) => toast.error(errorText(error, t`Could not reconnect ${item.name}`)),
  });

  const revokeConnection = useSave({
    save: (target: { id: string; label: string }, rpc) =>
      rpc.connections.revoke({ connectionId: target.id }),
    onSaved: (_result, target) => {
      setConfirm(null);
      toast.success(t`Revoked ${target.label}`);
      void refresh();
    },
    onFailed: (error, target) => toast.error(errorText(error, t`Could not revoke ${target.label}`)),
  });

  const revokeMcp = useSave({
    save: (target: { id: string; label: string }, rpc) =>
      rpc.mcp.oauth.disconnect({ serverId: target.id }),
    onSaved: (_result, target) => {
      setConfirm(null);
      toast.success(t`Signed out of ${target.label}`);
      void refresh();
    },
    onFailed: (error, target) =>
      toast.error(errorText(error, t`Could not sign out of ${target.label}`)),
  });

  const clearBrowser = useSave({
    save: (botId: string, rpc) => rpc.computer.clearSharedBrowserSessions({ botId }),
    onSaved: () => {
      setConfirm(null);
      toast.success(t`Shared browser sessions cleared`);
      void refresh();
    },
    onFailed: (error) => toast.error(errorText(error, t`Could not clear shared browser sessions`)),
  });

  const confirmBusy = revokeConnection.pending || revokeMcp.pending || clearBrowser.pending;

  function healthLabel(health: ConnectedAccountHealth): string {
    switch (health) {
      case "connected":
        return t`Connected`;
      case "expiring_soon":
        return t`Expiring soon`;
      case "needs_reauth":
        return t`Needs re-auth`;
      case "pending":
        return t`Pending`;
      case "disconnected":
        return t`Disconnected`;
    }
  }

  function scopeLabel(scope: ConnectedAccountScope, botCount?: number): string {
    switch (scope) {
      case "box":
        return t`All bots in box`;
      case "space":
        return t`This space`;
      case "selected_bots":
        return botCount !== undefined ? t`Selected bots (${botCount})` : t`Selected bots`;
      case "organization":
        return t`Organization`;
    }
  }

  function vaultKindLabel(kind: string): string {
    switch (kind) {
      case "login":
        return t`Logins`;
      case "api_key":
        return t`API keys`;
      case "card":
        return t`Cards`;
      case "contact":
        return t`Contacts`;
      case "variable":
        return t`Variables`;
      default:
        return kind;
    }
  }

  function handleConfirmAction() {
    if (!confirm) return;
    if (confirm.kind === "revoke_connection") {
      revokeConnection.run({ id: confirm.id, label: confirm.label });
      return;
    }
    if (confirm.kind === "revoke_mcp") {
      revokeMcp.run({ id: confirm.id, label: confirm.label });
      return;
    }
    if (confirm.kind === "clear_browser") {
      clearBrowser.run(confirm.botId);
    }
  }

  if (overviewQuery.isLoading && !data) {
    return (
      <div data-testid="connected-accounts-loading" className="text-body-sm text-muted-foreground">
        <Trans>Loading connected accounts…</Trans>
      </div>
    );
  }

  if (overviewQuery.isError && !data) {
    return (
      <SettingsCard data-testid="connected-accounts-error">
        <div className="flex items-center justify-between gap-4">
          <div className="text-body text-foreground">
            <Trans>Could not load connected accounts.</Trans>
          </div>
          <Button variant="secondary" size="sm" onClick={() => void overviewQuery.refetch()}>
            <Trans>Retry</Trans>
          </Button>
        </div>
      </SettingsCard>
    );
  }

  const connections = data?.connections ?? [];
  const mcpServers = data?.mcpServers ?? [];
  const sharedBrowser = data?.sharedBrowser;
  const vault = data?.vault;

  const attentionCount =
    connections.filter((c) => c.health === "needs_reauth" || c.health === "expiring_soon").length +
    mcpServers.filter((m) => m.health === "needs_reauth" || m.health === "expiring_soon").length;

  return (
    <div data-testid="connected-accounts-settings" className="space-y-6">
      <SettingsCard data-testid="connected-accounts-summary">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-body font-medium text-foreground">
              <Trans>Box account overview</Trans>
              {attentionCount > 0 ? (
                <Badge variant="destructive">
                  <Trans>{attentionCount} need attention</Trans>
                </Badge>
              ) : (
                <Badge variant="secondary">
                  <Trans>All healthy</Trans>
                </Badge>
              )}
            </div>
            <div className="flex flex-wrap gap-x-3 gap-y-1 text-body-sm text-muted-foreground">
              <span>
                <Trans>{connections.length} app connectors</Trans>
              </span>
              <span>
                <Trans>{mcpServers.length} MCP servers</Trans>
              </span>
              <span>
                <Trans>{sharedBrowser?.domains.length ?? 0} browser domains</Trans>
              </span>
              <span>
                <Trans>{vault?.totalCount ?? 0} vault credentials</Trans>
              </span>
            </div>
          </div>
          <Button
            variant="secondary"
            size="sm"
            disabled={overviewQuery.isFetching}
            onClick={() => void refresh()}
          >
            <RefreshCw className="size-3.5" />
            <Trans>Refresh</Trans>
          </Button>
        </div>
      </SettingsCard>

      <SettingsGroup
        data-testid="connected-accounts-connectors"
        title={
          <span className="inline-flex items-center gap-2">
            <Link2 className="size-4 text-muted-foreground" />
            <Trans>App connectors</Trans>
          </span>
        }
      >
        {connections.length === 0 ? (
          <SettingsRow
            label={<Trans>No app connectors</Trans>}
            description={<Trans>Connected OAuth apps will appear here.</Trans>}
          />
        ) : (
          connections.map((item) => {
            const updatedLabel = formatTimestamp(item.updatedAt);
            const actionDisabled = reconnectConnection.pending || revokeConnection.pending;
            return (
              <SettingsRow
                key={item.id}
                label={
                  <span className="inline-flex flex-wrap items-center gap-2">
                    <span>{item.displayName}</span>
                    <Badge variant={healthBadgeVariant(item.health)}>
                      {healthLabel(item.health)}
                    </Badge>
                    <Badge variant="outline">{scopeLabel(item.scope)}</Badge>
                  </span>
                }
                description={
                  <span className="flex flex-wrap gap-x-3 gap-y-0.5">
                    <span>{item.provider}</span>
                    {updatedLabel ? (
                      <span>
                        <Trans>Updated {updatedLabel}</Trans>
                      </span>
                    ) : null}
                  </span>
                }
                control={
                  <div className="flex items-center gap-2">
                    {item.canReconnect ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={actionDisabled}
                        onClick={() => reconnectConnection.run(item)}
                      >
                        <Trans>Reconnect</Trans>
                      </Button>
                    ) : null}
                    {item.canRevoke ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={actionDisabled}
                        onClick={() =>
                          setConfirm({
                            kind: "revoke_connection",
                            id: item.id,
                            label: item.displayName,
                          })
                        }
                      >
                        <Trans>Revoke</Trans>
                      </Button>
                    ) : null}
                  </div>
                }
              />
            );
          })
        )}
      </SettingsGroup>

      <SettingsGroup
        data-testid="connected-accounts-mcp"
        title={
          <span className="inline-flex items-center gap-2">
            <Server className="size-4 text-muted-foreground" />
            <Trans>MCP OAuth servers</Trans>
          </span>
        }
      >
        {mcpServers.length === 0 ? (
          <SettingsRow
            label={<Trans>No MCP servers</Trans>}
            description={
              <Trans>Remote and local MCP servers configured for your bots appear here.</Trans>
            }
          />
        ) : (
          mcpServers.map((item) => {
            const refreshedLabel = formatTimestamp(item.lastRefreshedAt);
            const expiresLabel = formatTimestamp(item.expiresAt);
            const actionDisabled = reconnectMcp.pending || revokeMcp.pending;
            return (
              <SettingsRow
                key={item.id}
                label={
                  <span className="inline-flex flex-wrap items-center gap-2">
                    <span>{item.name}</span>
                    <Badge variant={healthBadgeVariant(item.health)}>
                      {healthLabel(item.health)}
                    </Badge>
                    <Badge variant="outline">{scopeLabel(item.scope, item.botCount)}</Badge>
                  </span>
                }
                description={
                  <span className="flex flex-wrap gap-x-3 gap-y-0.5">
                    <span>{item.endpoint ?? item.transport}</span>
                    {refreshedLabel ? (
                      <span>
                        <Trans>Checked {refreshedLabel}</Trans>
                      </span>
                    ) : null}
                    {expiresLabel ? (
                      <span>
                        <Trans>Expires {expiresLabel}</Trans>
                      </span>
                    ) : null}
                    {item.healthMessage ? <span>{item.healthMessage}</span> : null}
                  </span>
                }
                control={
                  <div className="flex items-center gap-2">
                    {item.canReconnect ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={actionDisabled}
                        onClick={() => reconnectMcp.run(item)}
                      >
                        <Trans>Reconnect</Trans>
                      </Button>
                    ) : null}
                    {item.canRevoke ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={actionDisabled}
                        onClick={() =>
                          setConfirm({ kind: "revoke_mcp", id: item.id, label: item.name })
                        }
                      >
                        <Trans>Sign out</Trans>
                      </Button>
                    ) : null}
                  </div>
                }
              />
            );
          })
        )}
      </SettingsGroup>

      <SettingsGroup
        data-testid="connected-accounts-browser"
        title={
          <span className="inline-flex items-center gap-2">
            <Globe className="size-4 text-muted-foreground" />
            <Trans>Shared box browser sessions</Trans>
          </span>
        }
        action={
          sharedBrowser?.canClear && sharedBrowser.defaultBotId ? (
            <Button
              variant="secondary"
              size="sm"
              disabled={clearBrowser.pending}
              onClick={() =>
                setConfirm({ kind: "clear_browser", botId: sharedBrowser.defaultBotId! })
              }
            >
              <Trash2 className="size-3.5" />
              <Trans>Clear shared browser sessions</Trans>
            </Button>
          ) : null
        }
      >
        <SettingsRow
          label={<Trans>Domain-only visibility</Trans>}
          description={
            <Trans>
              Only domain names from the Team Computer shared browser profile are listed. Cookie
              values are never read or exposed.
            </Trans>
          }
        />
        {!sharedBrowser?.available ? (
          <SettingsRow
            label={<Trans>No Team Computer active</Trans>}
            description={
              <Trans>Start a Team Computer to share browser logins across bots in this box.</Trans>
            }
          />
        ) : sharedBrowser.domains.length === 0 ? (
          <SettingsRow
            label={<Trans>No signed-in browser domains</Trans>}
            description={
              sharedBrowser.computerState === "running" ? (
                <Trans>No cookies are stored in the shared Team Computer browser profile.</Trans>
              ) : (
                <Trans>
                  Team Computer is currently {sharedBrowser.computerState ?? "stopped"}.
                </Trans>
              )
            }
          />
        ) : (
          sharedBrowser.domains.map((entry) => {
            const usedLabel = formatTimestamp(entry.lastUsedAt);
            return (
              <SettingsRow
                key={entry.domain}
                label={entry.domain}
                description={usedLabel ? <Trans>Last used {usedLabel}</Trans> : undefined}
              />
            );
          })
        )}
      </SettingsGroup>

      <SettingsGroup
        data-testid="connected-accounts-vault"
        title={
          <span className="inline-flex items-center gap-2">
            <KeyRound className="size-4 text-muted-foreground" />
            <Trans>Vault credentials summary</Trans>
          </span>
        }
        action={
          <Button variant="secondary" size="sm" onClick={() => onSectionChange("vault")}>
            <Trans>Open Vault</Trans>
          </Button>
        }
      >
        <SettingsRow
          label={<Trans>{vault?.totalCount ?? 0} saved credentials</Trans>}
          description={
            <span className="flex flex-wrap gap-x-3 gap-y-0.5">
              <span>
                <Trans>{vault?.accountWideCount ?? 0} account-wide</Trans>
              </span>
              <span>
                <Trans>{vault?.restrictedCount ?? 0} restricted</Trans>
              </span>
              <span>
                <Trans>Secret values are never decrypted here.</Trans>
              </span>
            </span>
          }
        />
        {vault && vault.byKind.length > 0 ? (
          <SettingsRow
            label={<Trans>By type</Trans>}
            description={
              <span className="mt-1 inline-flex flex-wrap gap-1.5">
                {vault.byKind.map((entry) => (
                  <Badge key={entry.kind} variant="outline">
                    {vaultKindLabel(entry.kind)}: {entry.count}
                  </Badge>
                ))}
              </span>
            }
          />
        ) : null}
      </SettingsGroup>

      <ConfirmDialog
        open={confirm !== null}
        onCancel={() => setConfirm(null)}
        title={
          confirm?.kind === "revoke_connection" ? (
            <Trans>Revoke {confirm.label}?</Trans>
          ) : confirm?.kind === "revoke_mcp" ? (
            <Trans>Sign out of {confirm.label}?</Trans>
          ) : (
            <Trans>Clear shared browser sessions?</Trans>
          )
        }
        description={
          confirm?.kind === "revoke_connection" ? (
            <Trans>
              Bots will no longer be able to use {confirm.label} until you reconnect it.
            </Trans>
          ) : confirm?.kind === "revoke_mcp" ? (
            <Trans>
              This removes the saved OAuth grant for {confirm.label}. Bots will need you to sign in
              again.
            </Trans>
          ) : (
            <Trans>
              This signs out and clears cookies and site data for every bot sharing the Team
              Computer browser.
            </Trans>
          )
        }
        variant="destructive"
        busy={confirmBusy}
        confirmLabel={
          confirm?.kind === "revoke_connection" ? (
            <Trans>Revoke</Trans>
          ) : confirm?.kind === "revoke_mcp" ? (
            <Trans>Sign out</Trans>
          ) : (
            <Trans>Clear sessions</Trans>
          )
        }
        onConfirm={handleConfirmAction}
      />
    </div>
  );
}
