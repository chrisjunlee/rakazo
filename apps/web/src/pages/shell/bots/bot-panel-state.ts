import type { Bot } from "@rakazo/contracts";
import { botModelKey } from "@rakazo/core";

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
