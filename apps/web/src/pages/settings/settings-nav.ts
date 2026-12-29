import { useLingui } from "@lingui/react/macro";
import {
  Bell,
  Brain,
  Building2,
  CloudDownload,
  Cpu,
  CreditCard,
  FlaskConical,
  Gauge,
  Globe,
  KeyRound,
  Layers,
  Link2,
  MessageCircle,
  Monitor,
  MousePointer2,
  Settings,
  ShieldCheck,
  Volume2,
  Wallet,
} from "lucide-react";
import type { ComponentType } from "react";
import { desktopBridge } from "../../lib/platform/desktop";
import { useDesktopPhoneAccess } from "../../lib/platform/use-desktop-phone-access";
import type { SettingsSection } from "../shell/shell-overlay-url";

export type SettingsNavItem = {
  id: SettingsSection;
  label: string;
  icon: ComponentType<{ className?: string; strokeWidth?: number }>;
  /** One line under the page title, only where the name alone does not say what the page is for. */
  description?: string;
  keywords?: string[];
};

/** Sidebar order for the sections this deployment offers. A Space's own page opens from Spaces. */
export function settingsNavSectionIds(
  available: {
    messaging: boolean;
    wallet: boolean;
    computer: boolean;
    vpn: boolean;
    billing: boolean;
    updates: boolean;
    labs: boolean;
  },
  extras: { live: boolean },
): SettingsSection[] {
  return [
    "general",
    "models",
    "confirmations",
    "vault",
    "accounts",
    ...(available.wallet ? (["wallet"] as const) : []),
    ...(available.computer ? (["computer"] as const) : []),
    ...(available.vpn ? (["vpn"] as const) : []),
    "organization",
    "spaces",
    "memory",
    "voice",
    "sounds",
    ...(extras.live ? (["live"] as const) : []),
    ...(available.messaging ? (["messaging"] as const) : []),
    "usage",
    ...(available.billing ? (["billing"] as const) : []),
    ...(available.labs ? (["labs"] as const) : []),
    ...(available.updates ? (["updates"] as const) : []),
  ];
}

/** The settings sections this deployment offers, in nav order; a Space's own page opens from Spaces. */
export function useSettingsNavItems(available: {
  messaging: boolean;
  wallet: boolean;
  computer: boolean;
  vpn: boolean;
  billing: boolean;
  updates: boolean;
  labs: boolean;
}) {
  const { t } = useLingui();
  const { phoneAccess } = useDesktopPhoneAccess();
  const desktop = desktopBridge();
  const live = desktop?.platform === "darwin" || desktop?.platform === "win32";
  const ids = settingsNavSectionIds(
    { ...available, computer: available.computer || Boolean(phoneAccess) },
    { live: Boolean(desktop?.pointAskSettings) },
  );
  const navItems: SettingsNavItem[] = [
    // The essentials, then what bots can use, then how work is organized, then optional
    // features, then the account's usage and billing, then experiments.
    { id: "general", label: t`General`, icon: Settings },
    {
      id: "models",
      label: t`Models`,
      icon: Cpu,
      keywords: [t`Providers`, t`Connections`, t`API key`],
      description: t`Which LLMs your bots use.`,
    },
    {
      id: "confirmations",
      label: t`Approvals`,
      icon: ShieldCheck,
      description: t`When bots check with you before acting.`,
    },
    {
      id: "vault",
      label: t`Vault`,
      icon: KeyRound,
      description: t`Logins and keys your bots can use.`,
    },
    {
      id: "accounts",
      label: t`Connected accounts`,
      icon: Link2,
      keywords: [t`OAuth`, t`MCP`, t`Browser`, t`Cookies`, t`Connections`, t`Vault`],
      description: t`App connectors, MCP OAuth servers, shared browser sessions, and vault credentials.`,
    },
    ...(available.wallet
      ? [
          {
            id: "wallet" as const,
            label: t`Wallet`,
            icon: Wallet,
            description: t`Where your bots pay from.`,
          },
        ]
      : []),
    ...(available.computer || phoneAccess
      ? [
          {
            id: "computer" as const,
            label: phoneAccess ? t`Computers & phones` : t`Computers`,
            keywords: phoneAccess ? [t`Pair phone`, t`Phone access`] : undefined,
            icon: Monitor,
          },
        ]
      : []),
    ...(available.vpn
      ? [
          {
            id: "vpn" as const,
            label: "VPN",
            icon: Globe,
            description: "Connect bots to the internet through your own VPN.",
          },
        ]
      : []),
    { id: "organization", label: t`Organization`, icon: Building2 },
    {
      id: "spaces",
      label: t`Spaces`,
      icon: Layers,
      description: t`Spaces keep work apart. Bots, chats, memory and computers never cross between them.`,
    },
    {
      id: "memory",
      label: t`Memory`,
      icon: Brain,
      description: t`What your bots remember between chats.`,
    },
    {
      id: "voice",
      label: t`Voice`,
      icon: Volume2,
      description: t`Calls, dictation, and replies read aloud.`,
    },
    {
      id: "sounds",
      label: t`Sounds`,
      icon: Bell,
      description: t`Mute all sounds, or turn each alert on or off.`,
      keywords: [t`Mute all sounds`, t`Notifications`, t`Ringtone`],
    },
    ...(desktop?.pointAskSettings
      ? [
          {
            id: "live" as const,
            label: live ? t`Live control` : t`Point and Ask`,
            icon: MousePointer2,
            keywords: [t`Point and Ask`, t`Point Ask`, t`Keyboard shortcut`, t`Menu bar`, t`Tray`],
            description: live
              ? t`Control apps by voice with Live, or select part of the screen with Point and Ask.`
              : undefined,
          },
        ]
      : []),
    ...(available.messaging
      ? [
          {
            id: "messaging" as const,
            label: t`Messaging`,
            icon: MessageCircle,
            description: t`Chat with your bots from other apps.`,
          },
        ]
      : []),
    { id: "usage", label: t`Usage`, icon: Gauge },
    ...(available.billing ? [{ id: "billing" as const, label: t`Billing`, icon: CreditCard }] : []),
    ...(available.labs ? [{ id: "labs" as const, label: t`Labs`, icon: FlaskConical }] : []),
    ...(available.updates
      ? [{ id: "updates" as const, label: t`Updates`, icon: CloudDownload }]
      : []),
  ];
  const byId = new Map(navItems.map((item) => [item.id, item]));
  return {
    navItems: ids.flatMap((id) => {
      const item = byId.get(id);
      return item ? [item] : [];
    }),
    hasPhoneAccess: Boolean(phoneAccess),
  };
}
