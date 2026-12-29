export const messageMenuSymbols = [
  "reply",
  "edit",
  "copy",
  "copyId",
  "react",
  "quote",
  "speak",
  "select",
  "selectMessages",
  "unread",
  "pin",
  "unpin",
  "delete",
  "deleteTurn",
] as const;

export type MessageMenuSymbol = (typeof messageMenuSymbols)[number];

export type MessageMenuEntry = {
  id: string;
  title: string;
  symbol?: MessageMenuSymbol;
  displayInline?: boolean;
  destructive?: boolean;
  subactions?: MessageMenuEntry[];
};

const reactionPrefix = "reaction:";

export function messageMenuReactionId(reaction: string): string {
  return `${reactionPrefix}${reaction}`;
}

export function messageMenuReaction(id: string): string | null {
  return id.startsWith(reactionPrefix) ? id.slice(reactionPrefix.length) : null;
}

export function buildMessageContextMenu({
  labels,
  reactions,
  include,
  pin,
}: {
  labels: Record<
    Exclude<MessageMenuSymbol, "pin" | "unpin" | "edit" | "delete" | "deleteTurn">,
    string
  > & {
    edit?: string;
    delete?: string;
    deleteTurn?: string;
  };
  pin?: { name: "pin" | "unpin"; text: string };
  reactions: readonly string[];
  include: {
    reply?: boolean;
    edit?: boolean;
    quote: boolean;
    react: boolean;
    speak: boolean;
    select: boolean;
    selectMessages?: boolean;
    unread?: boolean;
    copyId?: boolean;
    delete?: boolean;
    deleteTurn?: boolean;
  };
}): MessageMenuEntry[] {
  const secondary: MessageMenuEntry[] = [
    ...(include.quote ? [entry("quote", labels.quote)] : []),
    ...(include.speak ? [entry("speak", labels.speak)] : []),
    ...(include.select ? [entry("select", labels.select)] : []),
    ...(include.selectMessages ? [entry("selectMessages", labels.selectMessages)] : []),
    ...(include.copyId ? [entry("copyId", labels.copyId)] : []),
  ];
  const destructive: MessageMenuEntry[] = [
    ...(include.deleteTurn && labels.deleteTurn
      ? [{ ...entry("deleteTurn", labels.deleteTurn), destructive: true }]
      : []),
    ...(include.delete && labels.delete
      ? [{ ...entry("delete", labels.delete), destructive: true }]
      : []),
  ];
  return [
    ...(include.reply !== false ? [entry("reply", labels.reply)] : []),
    ...(include.edit && labels.edit ? [entry("edit", labels.edit)] : []),
    ...(include.unread ? [entry("unread", labels.unread)] : []),
    ...(pin ? [entry(pin.name, pin.text)] : []),
    entry("copy", labels.copy),
    ...(include.react
      ? [
          {
            ...entry("react", labels.react),
            subactions: reactions.map((reaction) => ({
              id: messageMenuReactionId(reaction),
              title: reaction,
            })),
          },
        ]
      : []),
    ...(secondary.length > 0
      ? [
          {
            id: "secondary",
            title: "",
            displayInline: true,
            subactions: secondary,
          },
        ]
      : []),
    ...(destructive.length > 0
      ? [
          {
            id: "destructive",
            title: "",
            displayInline: true,
            subactions: destructive,
          },
        ]
      : []),
  ];
}

function entry(symbol: MessageMenuSymbol, title: string): MessageMenuEntry {
  return { id: symbol, title, symbol };
}
