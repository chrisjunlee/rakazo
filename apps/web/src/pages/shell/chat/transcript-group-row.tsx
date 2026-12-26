import type { ThreadMessage } from "@rakazo/contracts";
import type { VoiceChatGroup } from "@rakazo/core";
import { voiceChatHoldsMessage } from "@rakazo/core";
import { LazyVoiceChatCard } from "../../../components/call/LazyVoiceChatCard";
import { SubagentDelegationPanel } from "../../../components/messages/SubagentCard";
import type { createSpaceRpc } from "../../../lib/query/rpc";
import { TimeSeparator, UnreadDivider } from "./chat-context";
import { helperRowKey } from "./helper-details";

export function SubagentGroupRow({
  messages,
  separatorIds,
  unreadDividerId,
  locale,
  rpc,
}: {
  messages: readonly ThreadMessage[];
  separatorIds: ReadonlySet<string>;
  unreadDividerId: string | null;
  locale: string;
  rpc: ReturnType<typeof createSpaceRpc>;
}) {
  const dividerMsg = messages.find((message) => message.id === unreadDividerId);
  const separatorMsg = messages.find((message) => separatorIds.has(message.id));
  const delegationItems = messages.flatMap((message) =>
    message.blocks
      .filter(
        (block): block is Extract<ThreadMessage["blocks"][number], { kind: "subagent" }> =>
          block.kind === "subagent",
      )
      .map((block) => ({
        key: `${helperRowKey(message)}:${block.agentId}`,
        block,
        message,
        onStop:
          message.botId && !message.id.startsWith("subagent:")
            ? () => rpc.threads.stopHelper({ botId: message.botId!, messageId: message.id })
            : undefined,
      })),
  );
  return (
    <div>
      {separatorMsg ? <TimeSeparator createdAt={separatorMsg.createdAt} locale={locale} /> : null}
      {dividerMsg ? <UnreadDivider afterSeparator={Boolean(separatorMsg)} /> : null}
      <div className="flex justify-start">
        <SubagentDelegationPanel items={delegationItems} />
      </div>
    </div>
  );
}

export function VoiceChatGroupRow({
  group,
  separatorIds,
  unreadDividerId,
  locale,
  revealMessageId,
  onReveal,
  onCallBack,
}: {
  group: VoiceChatGroup<ThreadMessage>;
  separatorIds: ReadonlySet<string>;
  unreadDividerId: string | null;
  locale: string;
  revealMessageId?: string;
  onReveal: () => void;
  onCallBack?: () => void;
}) {
  const first = group.messages[0];
  const hasSeparator = Boolean(first && separatorIds.has(first.id));
  return (
    <div>
      {first && hasSeparator ? <TimeSeparator createdAt={first.createdAt} locale={locale} /> : null}
      {voiceChatHoldsMessage(group, unreadDividerId) ? (
        <UnreadDivider afterSeparator={hasSeparator} />
      ) : null}
      <LazyVoiceChatCard
        group={group}
        revealMessageId={revealMessageId}
        onReveal={onReveal}
        onCallBack={onCallBack}
      />
    </div>
  );
}
