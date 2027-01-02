import { useLingui } from "@lingui/react/macro";
import type { Bot, ThinkingLevel } from "@rakazo/contracts";
import { botModelKey, botModelPick, botModelState } from "@rakazo/core";
import { localizeModelEntry } from "@rakazo/i18n/model-provider";
import { thinkingLevelLabel } from "@rakazo/i18n/thinking-level";
import { Command, CommandGroup, CommandItem, CommandList, Kbd, toast } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useSave, useSpaceQueries } from "../../../lib/query/query";
import { errorText } from "../../../lib/query/user-error";
import { useMemberLimits } from "../../../lib/spaces/space-policy";
import { ChatModelPicker } from "../chat/chat-model-picker";
import { chordKeys, chordLabel, isApplePlatform } from "../shell-shortcuts";

/** What the shell's keys can do with the picker while it is shown. */
export type ComposerModelKeys = {
  stepThinking: () => boolean;
  /** Whether the list may open now; closing it always may. */
  canOpen: () => boolean;
};

/**
 * The chat's model beside Send, for people who turned it on. Its panel lists the models with the
 * thinking levels beside them; each pick saves to the bot.
 */
export function ComposerModelPicker({
  bot,
  disabled,
  onSaved,
  onConnect,
  onConnectProvider,
  open,
  onOpenChange,
  onKeysChange,
}: {
  bot: Bot;
  disabled?: boolean;
  onSaved: (bot: Bot) => void;
  /** Opens the model connections, offered when no provider is connected yet. */
  onConnect: () => void;
  /** Opens setup directly for a local CLI provider offered by the server. */
  onConnectProvider?: (provider: string) => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /**
   * Receives what the keyboard can do once the button is shown and usable, and null when it stops
   * being either, so the keys act only on a picker that is really there.
   */
  onKeysChange?: (keys: ComposerModelKeys | null) => void;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const credentials = useQuery(queries.models.credentials.queryOptions()).data;
  const catalog = useQuery(queries.models.list.queryOptions()).data;
  const me = useQuery(queries.me.queryOptions()).data;
  // A model the Space locks is not the chat's to change.
  const locked = Boolean(useMemberLimits().model);
  const onFailed = (error: Error) => toast.error(errorText(error, t`Could not change the model`));
  const saveModel = useSave({
    save: (key: string, client) => {
      const ctx = modelContextRef.current;
      const pick = botModelPick(
        key,
        ctx
          ? { thinkingLevel: ctx.thinkingLevel, supportedThinkingLevels: ctx.targetLevels(key) }
          : undefined,
      );
      pendingThinking.current = pick.thinkingLevel;
      return client.bots.update({ botId: bot.id, ...pick });
    },
    stale: [queries.bots.list.key()],
    onSaved,
    onFailed,
  });
  const saveThinking = useSave({
    save: (level: ThinkingLevel | null, client) =>
      client.bots.update({ botId: bot.id, thinkingLevel: level }),
    stale: [queries.bots.list.key()],
    onSaved,
    onFailed,
  });

  // The shell's key press calls the latest step, which reads this render's levels.
  const thinkingStep = useRef<(() => boolean) | null>(null);
  const modelContextRef = useRef<{
    thinkingLevel: ThinkingLevel | null;
    targetLevels: (key: string) => readonly ThinkingLevel[];
  } | null>(null);
  const pendingThinking = useRef<ThinkingLevel | null>(null);
  const saving = useRef(false);
  const ready = Boolean(credentials && catalog && me) && !disabled && !locked;
  useEffect(() => {
    if (!ready) return;
    onKeysChange?.({
      stepThinking: () => thinkingStep.current?.() ?? false,
      canOpen: () => !saving.current,
    });
    return () => onKeysChange?.(null);
  }, [onKeysChange, ready]);

  if (!credentials || !catalog || !me || locked) {
    thinkingStep.current = null;
    modelContextRef.current = null;
    return null;
  }
  const localizedCatalog = catalog.map(localizeModelEntry);
  const targetLevels = (key: string) =>
    botModelState({
      credentials,
      catalog: localizedCatalog,
      me,
      modelKey: key,
    }).thinkingLevels;
  modelContextRef.current = { thinkingLevel: bot.thinkingLevel, targetLevels };
  const savedKey = botModelKey(bot);
  const pendingModel = saveModel.pending ? saveModel.input : undefined;
  const modelPending = pendingModel !== undefined;
  const {
    shownKey,
    selectedName,
    selectedMark,
    choices,
    connectableCliProviders,
    thinkingLevels,
    defaultThinkingLevel,
    pickedModelKey,
    savedThinkingLevel,
    nothingConnected,
  } = botModelState({
    credentials,
    catalog: localizedCatalog,
    me,
    modelKey: pendingModel ?? savedKey,
  });
  // Keep the explicit level when the target model supports it (or clamps to the nearest level).
  const thinking: ThinkingLevel | null = modelPending
    ? pendingThinking.current
    : saveThinking.pending
      ? (saveThinking.input ?? null)
      : bot.thinkingLevel;
  // The level in use: the saved one, or the model's default while none is saved.
  const level = thinking ?? defaultThinkingLevel;
  const shownThinking = thinkingLevels.length ? thinkingLevelLabel(level) : undefined;
  const busy = disabled || saveModel.pending || saveThinking.pending;
  // A pick made mid-save would be dropped, so the key opens the list only when a click could.
  saving.current = busy;
  // Steps from the level in use (the default's when none is saved) to the next, wrapping. Landing
  // on the default's level saves Default, so the bot keeps following later default changes.
  thinkingStep.current =
    thinkingLevels.length && !busy
      ? () => {
          const current = thinkingLevels.findIndex((option) => option === level);
          const next = thinkingLevels[(current + 1) % thinkingLevels.length];
          if (next === undefined) return false;
          const value = savedThinkingLevel(next);
          // A model with one level has nowhere to step.
          if (value === thinking) return false;
          saveThinking.run(value);
          return true;
        }
      : null;
  const apple = isApplePlatform();
  const modelKeys = chordKeys({ apple }, "M", true);
  const thinkingKeys = chordKeys({ apple }, "E", true);
  return (
    <ChatModelPicker
      compact
      choices={choices}
      value={shownKey}
      // The button names the model alone; the list keeps each row's full name.
      selectedLabel={selectedName}
      mark={selectedMark}
      detail={shownThinking}
      disabled={busy}
      open={open}
      onOpenChange={onOpenChange}
      keyShortcuts={apple ? "Meta+Shift+M" : "Control+Shift+M"}
      hint={
        <>
          {t`Model`}
          <Kbd>{chordLabel({ apple }, modelKeys)}</Kbd>
          {thinkingLevels.length > 1 ? (
            <>
              <span className="ms-1">{t`Thinking`}</span>
              <Kbd>{chordLabel({ apple }, thinkingKeys)}</Kbd>
            </>
          ) : null}
        </>
      }
      onChange={(key) => {
        const saved = pickedModelKey(key);
        if (saved !== undefined) saveModel.run(saved);
      }}
      // A model with thinking levels keeps the panel open, so its level can be set next.
      // With no provider connected there is nothing to switch to, so the list offers a connection.
      onConnect={nothingConnected ? onConnect : undefined}
      connectProviders={connectableCliProviders}
      onConnectProvider={onConnectProvider}
      staysOpen={(key) => targetLevels(key).length > 0}
      aside={
        thinkingLevels.length
          ? (close) => (
              <Command className="h-auto rounded-none bg-popover">
                <CommandList className="max-h-none">
                  <CommandGroup heading={t`Thinking`}>
                    {thinkingLevels.map((option) => (
                      <CommandItem
                        key={option}
                        value={option}
                        data-checked={option === level}
                        // A model save resets thinking, so a level picked meanwhile would be lost.
                        disabled={saveModel.pending}
                        onSelect={() => {
                          const saved = savedThinkingLevel(option);
                          if (saved !== thinking) saveThinking.run(saved);
                          close();
                        }}
                      >
                        {thinkingLevelLabel(option)}
                      </CommandItem>
                    ))}
                  </CommandGroup>
                </CommandList>
              </Command>
            )
          : undefined
      }
    />
  );
}
