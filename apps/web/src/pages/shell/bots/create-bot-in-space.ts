import type { Bot } from "@rakazo/contracts";
import { bestEffort } from "@rakazo/logging/best-effort";
import type { RefObject } from "react";
import type { RpcClient } from "../../../lib/query/rpc";
import { rpcForSpace } from "../../../lib/query/rpc";
import type { CreateBotDialogInput } from "./create-bot-dialog";
import { createBotWithVpn } from "./create-bot-with-vpn";

// The shell that mounts in the new bot's space offers its focus card.
let pendingFocusBotId: string | null = null;

/** True once, when `botId` is the bot created in another space. */
export function takeFocusPrompt(botId: string): boolean {
  if (botId !== pendingFocusBotId) return false;
  pendingFocusBotId = null;
  return true;
}

/** Creates a bot in the chosen space, then opens it without mixing two spaces' state. */
export async function createBotInSpace(
  input: CreateBotDialogInput,
  client: RpcClient,
  shell: {
    navigationRevision: RefObject<number>;
    openSpaceChat: (spaceId: string, path: string) => void;
    openCreatedBot: (bot: Bot) => void;
    refreshBots: () => Promise<void>;
    refreshVpn?: () => Promise<void>;
    startFocusPrompt: (botId: string) => Promise<void>;
    closeDialog: () => void;
  },
): Promise<void> {
  const { spaceId, ...botInput } = input;
  const revision = shell.navigationRevision.current;
  const bot = input.vpn
    ? await createBotWithVpn(client, input, async () => {
        await shell.refreshVpn?.();
      })
    : await (spaceId ? rpcForSpace(spaceId) : client).bots.create({
        ...botInput,
        notifyOnFinish: true,
      });
  shell.closeDialog();
  if (spaceId) {
    // Moving on while the request ran keeps the user where they went, out of the other space.
    if (shell.navigationRevision.current !== revision) return;
    pendingFocusBotId = bot.id;
    shell.openSpaceChat(spaceId, `/app/${bot.id}`);
    return;
  }
  shell.openCreatedBot(bot);
  await shell.startFocusPrompt(bot.id);
  await bestEffort("refresh bots after creating one", shell.refreshBots());
}
