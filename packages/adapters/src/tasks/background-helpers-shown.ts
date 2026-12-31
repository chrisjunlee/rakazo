import type { MessageBlock } from "@rakazo/contracts";
import { MCP_APP_MIME_TYPE } from "@rakazo/contracts";
import type { Prisma } from "@rakazo/db";
import { chatResourceScope } from "../runs/assembly/chat-resource-scope.js";

type ShownBlock = Extract<
  MessageBlock,
  { kind: "file" | "image" | "app" | "products" | "chart" | "page" }
>;
const SHOWN_KINDS = new Set<MessageBlock["kind"]>([
  "file",
  "image",
  "app",
  "products",
  "chart",
  "page",
]);

/**
 * What a helper showed that its parent chat shows too: files, images, widgets, product cards,
 * charts and the latest card of each page, never its private text or steps. A widget or page is
 * forwarded only when this bot made it for this chat's group (or no group), in this Space, and a
 * page from a member's private chat only into that chat.
 */
export async function shownInParentChat(
  tx: Prisma.TransactionClient,
  run: { spaceId: string; botId: string; userId: string },
  chat: { groupId: string | null; memberUserId: string | null },
  blocks: MessageBlock[],
): Promise<ShownBlock[]> {
  const { groupId, memberUserId } = chat;
  const kept = blocks.filter((block): block is ShownBlock => SHOWN_KINDS.has(block.kind));
  // Each page keeps only its newest version's card, where that card came.
  const latest = new Map<string, ShownBlock & { kind: "page" }>();
  for (const block of kept) {
    if (block.kind !== "page") continue;
    const shown = latest.get(block.pageId);
    if (!shown || block.version >= shown.version) latest.set(block.pageId, block);
  }
  const candidates = kept.filter(
    (block) => block.kind !== "page" || latest.get(block.pageId) === block,
  );
  const appIds = candidates.flatMap((block) => (block.kind === "app" ? [block.artifactId] : []));
  const pageIds = candidates.flatMap((block) => (block.kind === "page" ? [block.pageId] : []));
  // Not by run: identical widget HTML is stored once and reused by later runs.
  const apps = appIds.length
    ? await tx.artifact.findMany({
        where: {
          id: { in: appIds },
          spaceId: run.spaceId,
          botId: run.botId,
          groupId,
          memberUserId,
          mimeType: MCP_APP_MIME_TYPE,
        },
        select: { id: true },
      })
    : [];
  const ownPages = pageIds.length
    ? await tx.page.findMany({
        where: {
          id: { in: pageIds },
          ...chatResourceScope({ ...run, groupId, memberUserId }),
        },
        select: { id: true },
      })
    : [];
  const appOk = new Set(apps.map(({ id }) => id));
  const pageOk = new Set(ownPages.map(({ id }) => id));
  return candidates.filter(
    (block) =>
      (block.kind !== "app" || appOk.has(block.artifactId)) &&
      (block.kind !== "page" || pageOk.has(block.pageId)),
  );
}
