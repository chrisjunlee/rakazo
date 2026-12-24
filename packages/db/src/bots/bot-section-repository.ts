import type { Actor, BotSection } from "@rakazo/contracts";
import type { Prisma, PrismaClient } from "../database/client.js";
import { BotSectionNameConflictError, IsolationError } from "../database/scope.js";
import { lockSpaceForContentCreation } from "../spaces/spaces.js";
import { safeIsSpaceOwner } from "./bot-access.js";

function toBotSection(section: {
  id: string;
  parentId: string | null;
  name: string;
  position: number;
  createdAt: Date;
  updatedAt: Date;
}): BotSection {
  return {
    id: section.id,
    parentId: section.parentId ?? null,
    name: section.name,
    position: section.position,
    createdAt: section.createdAt.toISOString(),
    updatedAt: section.updatedAt.toISOString(),
  };
}

export function createBotSectionRepos(
  prisma: PrismaClient,
  deps: {
    visibleBotWhere: (userId: string, spaceOwner: boolean) => Prisma.BotWhereInput;
    assertCanChangeBot: (
      tx: Prisma.TransactionClient,
      actor: Actor,
      bot: {
        id: string;
        userId: string;
        conversationMode: string;
        access: string;
        spaceRole: string | null;
      },
    ) => Promise<void>;
  },
) {
  async function listBotSectionsForSpaces(
    spaceIds: string[],
  ): Promise<Array<BotSection & { spaceId: string }>> {
    if (spaceIds.length === 0) return [];
    const sections = await prisma.botSection.findMany({
      where: { spaceId: { in: spaceIds } },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }],
    });
    return sections.map((section) => ({
      ...toBotSection(section),
      spaceId: section.spaceId,
    }));
  }

  return {
    async listBotSections(actor: Actor): Promise<BotSection[]> {
      return (await listBotSectionsForSpaces([actor.spaceId])).map(
        ({ spaceId: _spaceId, ...section }) => section,
      );
    },

    listBotSectionsForSpaces,

    async createBotSection(
      actor: Actor,
      input: { botId?: string; groupId?: string; name: string; parentId?: string | null },
    ) {
      const { name } = input;
      const parentId = input.parentId ?? null;
      return prisma.$transaction(async (tx) => {
        const spaceOwner = input.botId ? await safeIsSpaceOwner(tx, actor) : false;
        let target: { id: string } | null = null;
        if (input.botId) {
          const targetBot = await tx.bot.findFirst({
            where: {
              id: input.botId,
              spaceId: actor.spaceId,
              archivedAt: null,
              AND: [deps.visibleBotWhere(actor.userId, spaceOwner)],
            },
            select: {
              id: true,
              userId: true,
              conversationMode: true,
              access: true,
              spaceRole: true,
            },
          });
          if (!targetBot) throw new IsolationError();
          await deps.assertCanChangeBot(tx, actor, targetBot);
          target = targetBot;
        } else if (input.groupId) {
          const targetGroup = await tx.chatGroup.findFirst({
            where: {
              id: input.groupId,
              spaceId: actor.spaceId,
              archivedAt: null,
            },
            select: { id: true },
          });
          if (!targetGroup) throw new IsolationError();
          target = targetGroup;
        }

        if (parentId !== null) {
          const parent = await tx.botSection.findFirst({
            where: { id: parentId, spaceId: actor.spaceId },
            select: { id: true },
          });
          if (!parent) throw new IsolationError();
        }

        // Sections belong to the space: a name another member already used at the same level
        // is the same section when filing a chat, or a conflict when creating a standalone section.
        await lockSpaceForContentCreation(tx, actor);
        const existing = await tx.botSection.findFirst({
          where: { spaceId: actor.spaceId, parentId, name },
          orderBy: [{ position: "asc" }, { createdAt: "asc" }],
        });
        if (existing && !target) throw new BotSectionNameConflictError();
        const section =
          existing ??
          (await tx.botSection.create({
            data: {
              spaceId: actor.spaceId,
              userId: actor.userId,
              parentId,
              name,
              position:
                ((
                  await tx.botSection.aggregate({
                    where: { spaceId: actor.spaceId, parentId },
                    _max: { position: true },
                  })
                )._max.position ?? -1) + 1,
            },
          }));
        if (input.botId && target) {
          await tx.bot.update({ where: { id: target.id }, data: { sectionId: section.id } });
        } else if (input.groupId && target) {
          await tx.chatGroup.update({
            where: { id: target.id },
            data: { sectionId: section.id },
          });
        }
        return toBotSection(section);
      });
    },

    async updateBotSection(
      actor: Actor,
      input: { sectionId: string; name?: string; parentId?: string | null },
    ) {
      const section = await prisma.$transaction(async (tx) => {
        const existing = await tx.botSection.findFirst({
          where: {
            id: input.sectionId,
            spaceId: actor.spaceId,
          },
        });
        if (!existing) throw new IsolationError();
        const nextName = input.name ?? existing.name;
        const nextParentId = input.parentId !== undefined ? input.parentId : existing.parentId;
        if (nextName === existing.name && nextParentId === existing.parentId) return existing;
        // Serializes with section creation so two members cannot both end up with one name
        // or form a cycle concurrently.
        await lockSpaceForContentCreation(tx, actor);
        if (nextParentId !== null) {
          if (nextParentId === existing.id) throw new IsolationError();
          const allSections = await tx.botSection.findMany({
            where: { spaceId: actor.spaceId },
            select: { id: true, parentId: true },
          });
          const byId = new Map(allSections.map((item) => [item.id, item.parentId]));
          if (!byId.has(nextParentId)) throw new IsolationError();
          const seen = new Set<string>([existing.id]);
          let cursor: string | null | undefined = nextParentId;
          while (cursor) {
            if (seen.has(cursor)) throw new IsolationError();
            seen.add(cursor);
            cursor = byId.get(cursor) ?? null;
          }
        }
        const taken = await tx.botSection.findFirst({
          where: {
            spaceId: actor.spaceId,
            parentId: nextParentId,
            name: nextName,
            id: { not: existing.id },
          },
          select: { id: true },
        });
        if (taken) throw new BotSectionNameConflictError();
        return tx.botSection.update({
          where: { id: existing.id },
          data: { name: nextName, parentId: nextParentId },
        });
      });
      return toBotSection(section);
    },

    async reorderBotSections(
      actor: Actor,
      input: { parentId: string | null; sectionIds: string[] },
    ): Promise<BotSection[]> {
      return prisma.$transaction(async (tx) => {
        await lockSpaceForContentCreation(tx, actor);
        const siblings = await tx.botSection.findMany({
          where: { spaceId: actor.spaceId, parentId: input.parentId },
          orderBy: [{ position: "asc" }, { createdAt: "asc" }],
        });
        const byId = new Map(siblings.map((item) => [item.id, item]));
        const seen = new Set<string>();
        const ordered: typeof siblings = [];
        for (const id of input.sectionIds) {
          const item = byId.get(id);
          if (!item || seen.has(id)) continue;
          seen.add(id);
          ordered.push(item);
        }
        for (const item of siblings) {
          if (!seen.has(item.id)) ordered.push(item);
        }
        for (const [index, item] of ordered.entries()) {
          if (item.position !== index) {
            await tx.botSection.update({
              where: { id: item.id },
              data: { position: index },
            });
          }
        }
        const all = await tx.botSection.findMany({
          where: { spaceId: actor.spaceId },
          orderBy: [{ position: "asc" }, { createdAt: "asc" }],
        });
        return all.map(toBotSection);
      });
    },

    /**
     * Delete one of the space's sections; its bots and groups stay, unsectioned (FK SetNull),
     * and direct subsections are promoted to the deleted section's parent (or top-level).
     */
    async deleteBotSection(actor: Actor, input: { sectionId: string }) {
      return prisma.$transaction(async (tx) => {
        // The row lock blocks concurrent moves into this section until the delete commits.
        const locked = await tx.$queryRaw<Array<{ id: string; parentId: string | null }>>`
          SELECT id, "parentId"
          FROM bot_sections
          WHERE id = ${input.sectionId}
            AND "spaceId" = ${actor.spaceId}
          FOR UPDATE
        `;
        const target = locked[0];
        if (locked.length !== 1 || !target) throw new IsolationError();
        const where = { sectionId: input.sectionId };
        const releasedBots = await tx.bot.count({ where });
        const releasedGroups = await tx.chatGroup.count({ where });
        await tx.botSection.updateMany({
          where: { spaceId: actor.spaceId, parentId: input.sectionId },
          data: { parentId: target.parentId },
        });
        await tx.botSection.delete({ where: { id: input.sectionId } });
        return { id: input.sectionId, releasedBots, releasedGroups };
      });
    },
  };
}
