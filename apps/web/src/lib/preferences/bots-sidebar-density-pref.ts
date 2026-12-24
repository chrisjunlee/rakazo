import { createStoredPreference } from "./stored-preference";

export type BotsSidebarDensity = "comfortable" | "compact" | "minimal";

const BOTS_SIDEBAR_DENSITY_STORAGE_KEY = "rakazo.botsSidebarDensity";

export function normalizeBotsSidebarDensity(raw: string | null | undefined): BotsSidebarDensity {
  const value = raw?.trim().toLowerCase();
  if (value === "compact" || value === "minimal") return value;
  return "comfortable";
}

export const botsSidebarDensityPreference = createStoredPreference<BotsSidebarDensity>({
  key: BOTS_SIDEBAR_DENSITY_STORAGE_KEY,
  parse: normalizeBotsSidebarDensity,
  serialize: normalizeBotsSidebarDensity,
});
