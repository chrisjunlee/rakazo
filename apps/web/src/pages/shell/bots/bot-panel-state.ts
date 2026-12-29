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
