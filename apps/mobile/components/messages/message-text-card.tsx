import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { formatRunDuration } from "@rakazo/core";
import { typeScale } from "@rakazo/ui-tokens";
import type { ReactNode } from "react";
import { useContext } from "react";
import { Pressable, Text, View } from "react-native";
import type { MobileMessage } from "../../lib/api/mobile-types";
import { blockText } from "../../lib/api/mobile-types";
import { mobileTokens } from "../../lib/appearance/appearance";
import {
  mentionedBots,
  textWithMentions,
  UserMentionsContext,
} from "../../lib/messages/message-mentions";
import type { UserBubble } from "../../lib/messages/user-bubble";
import { withUserBubble } from "../../lib/messages/user-bubble";
import { useResolvedAppearance } from "../../lib/native/native";
import type { MessageActionProps } from "../thread/message-bubble";
import { MessageCaption } from "./message-caption";

const OPEN_BOT_ACTION = "open-bot:";

export function MessageTextCard({
  quoteLines,
  message,
  durationMs,
  edited = false,
  outgoing,
  speaker,
  speakerColor,
  actionProps,
  surfaceGestures = false,
  userBubble,
}: {
  quoteLines?: ReactNode;
  message: MobileMessage;
  /** The run's wall clock, captioned faintly at the bubble's lower right once it finished. */
  durationMs?: number;
  /** Subtle caption shown at the lower right of an edited user bubble. */
  edited?: boolean;
  outgoing: boolean;
  speaker?: string;
  speakerColor?: string;
  actionProps: MessageActionProps;
  surfaceGestures?: boolean;
  userBubble?: UserBubble;
}) {
  const colorScheme = useResolvedAppearance();
  const tokens = withUserBubble(mobileTokens(), userBubble);
  const contentText = blockText(message);
  const { t } = useLingui();
  const userMentions = useContext(UserMentionsContext);
  if (!contentText && !quoteLines) return null;
  // Offer mentioned bots alongside message actions on the element that reads the caption.
  const bots =
    message.role === "user" && userMentions
      ? mentionedBots(textWithMentions(contentText, userMentions.targets))
      : [];
  const accessibilityActions = bots.length
    ? [
        ...(actionProps.accessibilityActions ?? []),
        ...bots.map((bot) => ({
          name: `${OPEN_BOT_ACTION}${bot.id}`,
          label: t`Open ${ph({ name: bot.name })}`,
        })),
      ]
    : actionProps.accessibilityActions;
  const actions: MessageActionProps = {
    accessibilityActions,
    onAccessibilityAction: (event) => {
      const actionName = event.nativeEvent.actionName;
      const bot = bots.find((candidate) => `${OPEN_BOT_ACTION}${candidate.id}` === actionName);
      if (bot) userMentions?.onOpenBot(bot.id, bot.name);
      else actionProps.onAccessibilityAction?.(event);
    },
  };
  const duration = outgoing ? null : formatRunDuration(durationMs);
  const caption = contentText ? (
    <MessageCaption
      role={message.role}
      received={!outgoing}
      text={contentText}
      tokens={tokens}
      colorScheme={colorScheme}
      streaming={message.id.startsWith("progress:")}
    />
  ) : null;
  // Keep the quote buttons independently focusable. Each also carries the message actions.
  const Surface = surfaceGestures ? View : Pressable;
  return (
    <Surface
      {...(quoteLines ? {} : actions)}
      accessible={!quoteLines}
      onLongPress={surfaceGestures ? undefined : actionProps.onLongPress}
      style={{
        flexShrink: 1,
        minWidth: 0,
        maxWidth: "100%",
        backgroundColor: outgoing ? tokens.chatUser : tokens.muted,
        paddingHorizontal: 14,
        paddingVertical: 9,
        borderRadius: 20,
      }}
    >
      {speaker ? (
        <Text
          style={{
            color: speakerColor ?? tokens.mutedForeground,
            ...typeScale.footnote,
            marginBottom: 4,
          }}
        >
          {speaker}
        </Text>
      ) : null}
      {quoteLines}
      {quoteLines && caption ? (
        <View accessible {...actions}>
          {caption}
        </View>
      ) : (
        caption
      )}
      {duration ? (
        <Text
          testID="message-duration"
          style={{
            color: tokens.mutedForeground,
            ...typeScale.footnote,
            textAlign: "right",
            marginTop: 2,
            opacity: 0.7,
          }}
        >
          {duration}
        </Text>
      ) : null}
      {edited ? (
        <Text
          testID="message-edited-indicator"
          style={{
            color: outgoing ? tokens.chatUserForeground : tokens.mutedForeground,
            ...typeScale.footnote,
            textAlign: "right",
            marginTop: 2,
            opacity: 0.75,
          }}
        >
          {t`(edited)`}
        </Text>
      ) : null}
    </Surface>
  );
}
