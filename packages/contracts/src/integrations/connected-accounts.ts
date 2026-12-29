import * as z from "zod";
import { Id } from "../ids.js";

const ConnectedAccountHealthSchema = z.enum([
  "connected",
  "expiring_soon",
  "needs_reauth",
  "pending",
  "disconnected",
]);

const ConnectedAccountScopeSchema = z.enum(["box", "space", "selected_bots", "organization"]);

const ConnectedAccountConnectionSchema = z.object({
  id: Id,
  connectorId: z.string(),
  provider: z.string(),
  displayName: z.string(),
  health: ConnectedAccountHealthSchema,
  scope: ConnectedAccountScopeSchema,
  updatedAt: z.string(),
  organizationManaged: z.boolean(),
  canReconnect: z.boolean(),
  canRevoke: z.boolean(),
});

const ConnectedAccountMcpServerSchema = z.object({
  id: Id,
  name: z.string(),
  transport: z.string(),
  endpoint: z.string().nullable(),
  authMode: z.enum(["oauth", "bearer", "headers", "none"]),
  health: ConnectedAccountHealthSchema,
  healthMessage: z.string().nullable(),
  scope: ConnectedAccountScopeSchema,
  botCount: z.number().int().nonnegative(),
  allBots: z.boolean(),
  allSpaces: z.boolean(),
  lastRefreshedAt: z.string().nullable(),
  expiresAt: z.string().nullable(),
  organizationManaged: z.boolean(),
  canReconnect: z.boolean(),
  canRevoke: z.boolean(),
});

const SharedBrowserDomainSchema = z.object({
  domain: z.string(),
  lastUsedAt: z.string().nullable(),
});

const ConnectedAccountSharedBrowserSchema = z.object({
  available: z.boolean(),
  computerId: Id.nullable(),
  computerState: z.string().nullable(),
  defaultBotId: Id.nullable(),
  domains: z.array(SharedBrowserDomainSchema),
  canClear: z.boolean(),
});

const ConnectedAccountVaultItemSchema = z.object({
  id: Id,
  label: z.string(),
  kind: z.string(),
  domain: z.string().nullable(),
  scope: ConnectedAccountScopeSchema,
  updatedAt: z.string(),
});

const ConnectedAccountVaultSummarySchema = z.object({
  totalCount: z.number().int().nonnegative(),
  accountWideCount: z.number().int().nonnegative(),
  restrictedCount: z.number().int().nonnegative(),
  byKind: z.array(
    z.object({
      kind: z.string(),
      count: z.number().int().nonnegative(),
    }),
  ),
  items: z.array(ConnectedAccountVaultItemSchema),
});

export const ConnectedAccountsOverviewSchema = z.object({
  connections: z.array(ConnectedAccountConnectionSchema),
  mcpServers: z.array(ConnectedAccountMcpServerSchema),
  sharedBrowser: ConnectedAccountSharedBrowserSchema,
  vault: ConnectedAccountVaultSummarySchema,
});

export type ConnectedAccountHealth = z.infer<typeof ConnectedAccountHealthSchema>;
export type ConnectedAccountScope = z.infer<typeof ConnectedAccountScopeSchema>;
export type ConnectedAccountsOverview = z.infer<typeof ConnectedAccountsOverviewSchema>;
