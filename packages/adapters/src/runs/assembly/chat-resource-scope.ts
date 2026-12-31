export function chatResourceScope(owner: {
  spaceId: string;
  userId: string;
  botId: string;
  groupId: string | null;
  memberUserId: string | null;
}) {
  const { spaceId, userId, botId, groupId, memberUserId } = owner;
  return {
    spaceId,
    userId,
    OR: groupId ? [{ botId }, { groupId }] : [{ botId }],
    AND: [{ OR: [{ memberUserId: null }, ...(memberUserId ? [{ memberUserId }] : [])] }],
  };
}
