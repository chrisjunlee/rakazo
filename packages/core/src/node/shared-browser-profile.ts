const SHARED_TEAM_SCREEN_PREFIX = "team-shared-";

/** Shared screen/browser-profile key for bots on a Team Computer in a space. */
export function sharedTeamScreenId(spaceId: string): string {
  return `${SHARED_TEAM_SCREEN_PREFIX}${spaceId}`;
}

export function isSharedTeamScreenId(screenId: string | undefined): boolean {
  return typeof screenId === "string" && screenId.startsWith(SHARED_TEAM_SCREEN_PREFIX);
}

/**
 * Resolve which screen/browser profile a bot uses:
 * - Private computers (separate VM/container) always use the bot's own profile.
 * - Team computers default to one shared browser profile per space so logins/cookies persist
 *   across bots; setting `browserProfileMode = "isolated"` gives a bot its own Chrome instance.
 */
export function resolveBotScreenId(input: {
  computerMode: string;
  spaceId: string;
  botId: string;
  browserProfileMode?: string | null;
}): string {
  if (input.computerMode !== "team") return input.botId;
  if (input.browserProfileMode === "isolated") return input.botId;
  return sharedTeamScreenId(input.spaceId);
}
