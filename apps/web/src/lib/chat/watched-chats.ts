/** Bots whose chat is on screen somewhere besides the open chat, such as a Multiview tile. */
const watched = new Map<string, number>();

/** Counts one view of a bot's chat; the returned function drops it. */
export function watchChat(botId: string): () => void {
  watched.set(botId, (watched.get(botId) ?? 0) + 1);
  return () => {
    const left = (watched.get(botId) ?? 1) - 1;
    if (left > 0) watched.set(botId, left);
    else watched.delete(botId);
  };
}

export function chatIsWatched(botId: string): boolean {
  return watched.has(botId);
}
