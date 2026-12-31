import type {
  Bot,
  BotAvatarSet,
  ComputerMode,
  ConversationMode,
  ReplyMode,
  ThinkingLevel,
} from "@rakazo/contracts";
import { botModelKey } from "@rakazo/core";

export type BotSettingsSavePatch = {
  name?: string;
  description?: string;
  instructions?: string;
  color?: string;
  avatarSet?: BotAvatarSet;
  notifyOnFinish?: boolean;
  computerMode?: ComputerMode;
  browserProfileMode?: "shared" | "isolated";
  maxParallelSubagents?: number | null;
  autoSpeak?: boolean;
  fleetManagement?: boolean;
  crossSpaceCommunication?: boolean;
  dailyCheckIns?: boolean;
  replyMode?: ReplyMode;
  conversationMode?: ConversationMode;
  voiceId?: string | null;
  modelProvider?: string | null;
  modelId?: string | null;
  thinkingLevel?: ThinkingLevel | null;
  disabledBuiltinTools?: string[];
};

/** The fields saved together as soon as one changes, in the order their saved snapshot keeps them. */
export function advancedValues(bot: Bot) {
  return [
    botModelKey(bot),
    bot.thinkingLevel ?? "",
    bot.computerMode,
    bot.autoSpeak,
    bot.voiceId ?? "",
  ] as const;
}

export function botValuesSnapshot(bot: Bot) {
  return JSON.stringify([
    bot.name,
    bot.description,
    bot.color,
    bot.avatarSet,
    bot.notifyOnFinish ?? true,
    advancedValues(bot),
  ]);
}

export function sameStringList(left: readonly string[], right: readonly string[]) {
  return left.length === right.length && left.every((entry, index) => entry === right[index]);
}

export const DIRECT_SAVE_KEYS = [
  "crossSpaceCommunication",
  "dailyCheckIns",
  "fleetManagement",
  "replyMode",
  "conversationMode",
  "browserProfileMode",
  "maxParallelSubagents",
] as const;

export function changedBotSettings(bot: Bot) {
  return {
    readAloud: bot.autoSpeak || Boolean(bot.voiceId),
    dailyCheckIns: bot.dailyCheckIns === false,
    crossSpaceCommunication: bot.crossSpaceCommunication === false,
    tools: (bot.disabledBuiltinTools ?? []).length > 0,
    replyMode: bot.replyMode === "messages",
  };
}

export const NO_CREDENTIALS: never[] = [];
export const NO_CATALOG: never[] = [];
