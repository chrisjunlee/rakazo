import { useEffect } from "react";
import { watchChat } from "../../../lib/chat/watched-chats";
import { useEventListener } from "../../../lib/use-event-listener";

/**
 * While a tile's chat is on screen its replies are seen: they are marked read and raise no
 * notification, as in the open chat.
 */
export function useWatchedChat({
  botId,
  unread,
  watched,
  onSeen,
}: {
  botId: string;
  unread: boolean;
  watched: boolean;
  onSeen: (botId: string) => void;
}) {
  useEffect(() => (watched ? watchChat(botId) : undefined), [botId, watched]);
  const see = () => {
    if (watched && unread) onSeen(botId);
  };
  useEffect(see, [botId, unread, watched]);
  // A reply that arrived while the window was away is seen on coming back.
  useEventListener(watched && unread ? window : null, "focus", see);
  useEventListener(watched && unread ? document : null, "visibilitychange", see);
}
