import type { RouterContext } from "./context.js";

export function botSectionRoutes({ authed, repos }: RouterContext) {
  return {
    list: authed.botSections.list.handler(async ({ context }) =>
      repos.listBotSections(context.actor),
    ),
    create: authed.botSections.create.handler(async ({ context, input }) =>
      repos.createBotSection(context.actor, input),
    ),
    update: authed.botSections.update.handler(async ({ context, input }) =>
      repos.updateBotSection(context.actor, input),
    ),
    reorder: authed.botSections.reorder.handler(async ({ context, input }) =>
      repos.reorderBotSections(context.actor, input),
    ),
    remove: authed.botSections.remove.handler(async ({ context, input }) =>
      repos.deleteBotSection(context.actor, input),
    ),
  };
}
