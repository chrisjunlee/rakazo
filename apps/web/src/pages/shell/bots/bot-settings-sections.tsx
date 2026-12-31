import { Trans, useLingui } from "@lingui/react/macro";
import type {
  ComputerMode,
  ComputerResourceOverrides,
  ComputerStatus,
  ConversationMode,
  ThinkingLevel,
} from "@rakazo/contracts";
import {
  BOT_COMPUTER_MODES,
  BOT_DESCRIPTION_MAX_LENGTH,
  BOT_MAX_PARALLEL_SUBAGENTS_MAX,
  BOT_MAX_PARALLEL_SUBAGENTS_MIN,
  BUILTIN_TOOL_NAMES,
} from "@rakazo/contracts";
import type { ChatModelChoice, ConnectableCliProvider } from "@rakazo/core";
import { thinkingLevelLabel } from "@rakazo/i18n/thinking-level";
import {
  Button,
  Field,
  FieldError,
  FieldLabel,
  Input,
  OptionSelect,
  Popover,
  PopoverContent,
  PopoverTrigger,
  SectionHeading,
  Switch,
  Textarea,
  Toggle,
} from "@rakazo/ui-web";
import { X } from "lucide-react";
import type { ReactNode, RefObject } from "react";
import { useState } from "react";
import { ConfirmDialog } from "../../../components/ConfirmDialog";
import { ChatModelPicker } from "../chat/chat-model-picker";

export function ComputerModePicker({
  value,
  onChange,
}: {
  value: ComputerMode;
  onChange: (value: ComputerMode) => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-2">
      {BOT_COMPUTER_MODES.map((mode) => (
        <Toggle
          key={mode}
          variant="outline"
          pressed={value === mode}
          onPressedChange={(pressed) => {
            if (pressed) onChange(mode);
          }}
          className="capitalize aria-pressed:border-foreground/40 aria-pressed:text-foreground"
        >
          {mode === "team" ? <Trans>Team</Trans> : <Trans>Private</Trans>}
        </Toggle>
      ))}
    </div>
  );
}

function formatLimitsSummary(overrides?: ComputerResourceOverrides | null): string | null {
  if (!overrides) return null;
  const parts: string[] = [];
  if (overrides.cpuLimit) parts.push(`${overrides.cpuLimit} vCPU`);
  if (overrides.memoryLimit) parts.push(overrides.memoryLimit);
  if (overrides.computerImage) parts.push(overrides.computerImage);
  return parts.length > 0 ? parts.join(", ") : null;
}

function computerSectionLabel(host?: ComputerStatus["host"]) {
  if (host?.machineName) {
    const label = host.address ? `${host.machineName} (${host.address})` : host.machineName;
    if (host.locality === "remote") {
      return (
        <span className="font-bold text-blue-600 dark:text-blue-400">
          <Trans>Computer: {label}</Trans>
        </span>
      );
    }
    return <Trans>Computer: {label}</Trans>;
  }
  if (host?.locality === "remote") {
    return (
      <span className="font-bold text-blue-600 dark:text-blue-400">
        {host.address ? <Trans>Remote {host.address}</Trans> : <Trans>Remote</Trans>}
      </span>
    );
  }
  if (host?.locality === "local") return <Trans>Local</Trans>;
  return <Trans>Computer</Trans>;
}

export function ComputerHostHeader({
  host,
  overrides,
  onChangeMachine,
}: {
  host?: ComputerStatus["host"];
  overrides?: ComputerResourceOverrides | null;
  onChangeMachine?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const label = computerSectionLabel(host);
  const limitsSummary = formatLimitsSummary(overrides);
  if (!host) return label;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            data-testid="computer-host-pill"
            className="inline-flex cursor-pointer items-center gap-1 rounded-sm text-start outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          />
        }
      >
        {label}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 space-y-2.5 p-3">
        <div className="space-y-1">
          <div className="text-body-sm font-medium text-foreground">
            {host.machineName ?? (host.locality === "remote" ? <Trans>Remote host</Trans> : <Trans>Local host</Trans>)}
          </div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-caption">
            <dt className="text-muted-foreground">
              <Trans>Locality</Trans>
            </dt>
            <dd className="text-foreground capitalize">
              {host.locality === "remote" ? <Trans>Remote</Trans> : <Trans>Local</Trans>}
            </dd>
            {host.address ? (
              <>
                <dt className="text-muted-foreground">
                  <Trans>Address</Trans>
                </dt>
                <dd className="truncate font-mono text-foreground">{host.address}</dd>
              </>
            ) : null}
            {host.providerKind ? (
              <>
                <dt className="text-muted-foreground">
                  <Trans>Provider</Trans>
                </dt>
                <dd className="text-foreground">{host.providerKind}</dd>
              </>
            ) : null}
            {limitsSummary ? (
              <>
                <dt className="text-muted-foreground">
                  <Trans>Limits</Trans>
                </dt>
                <dd className="text-foreground">{limitsSummary}</dd>
              </>
            ) : null}
          </dl>
        </div>
        {onChangeMachine ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="w-full"
            data-testid="computer-host-change-machine"
            onClick={() => {
              setOpen(false);
              onChangeMachine();
            }}
          >
            <Trans>Change machine</Trans>
          </Button>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

/** A panel section: its label, an optional control beside it, then its content. */
export function PanelSection({
  label,
  action,
  children,
}: {
  label: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section>
      <SectionHeading variant="label" className="mb-2 flex min-h-6 items-center justify-between">
        {label}
        {action}
      </SectionHeading>
      {children}
    </section>
  );
}

/** Rows of one card. */
export function SettingsCard({ children }: { children: ReactNode }) {
  return <div className="rounded-xl bg-muted/50 px-4 py-1">{children}</div>;
}

export function SwitchRow({
  id,
  label,
  checked,
  disabled,
  onChange,
}: {
  id: string;
  label: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <Field orientation="horizontal" className="min-h-12 justify-between gap-3">
      <FieldLabel htmlFor={id} className="cursor-pointer font-normal text-foreground">
        {label}
      </FieldLabel>
      <Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </Field>
  );
}

function humanizeTool(name: string) {
  const words = name.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The model row and, when the model offers levels, a thinking row under it. */
export function ModelRow({
  ids,
  containerRef,
  locked,
  choices,
  connectProviders,
  onConnectProvider,
  value,
  onModelChange,
  thinkingOptions,
  thinkingLevel,
  onThinkingLevelChange,
  disabled,
}: {
  ids: string;
  containerRef: RefObject<HTMLDivElement | null>;
  /** The model the Space runs every bot on, shown in place of the bot's own. */
  locked?: string;
  choices: readonly ChatModelChoice[];
  connectProviders?: readonly ConnectableCliProvider[];
  onConnectProvider?: (provider: string) => void;
  value: string;
  onModelChange: (key: string) => void;
  thinkingOptions: ThinkingLevel[];
  /** The level in use, the model's default while none is saved. */
  thinkingLevel: ThinkingLevel;
  onThinkingLevelChange: (level: string) => void;
  disabled?: boolean;
}) {
  return (
    <>
      <div ref={containerRef}>
        <ChatModelPicker
          id={`${ids}-model`}
          choices={choices}
          connectProviders={connectProviders}
          onConnectProvider={onConnectProvider}
          value={value}
          onChange={onModelChange}
          disabled={locked !== undefined || disabled}
          selectedLabel={locked}
        />
      </div>
      {thinkingOptions.length && locked === undefined ? (
        <Field orientation="horizontal" className="min-h-12 justify-between gap-3">
          <FieldLabel htmlFor={`${ids}-thinking`} className="font-normal text-foreground">
            <Trans>Thinking</Trans>
          </FieldLabel>
          <OptionSelect
            id={`${ids}-thinking`}
            className="w-fit max-w-2/3"
            value={thinkingLevel}
            disabled={disabled}
            onValueChange={onThinkingLevelChange}
            options={thinkingOptions.map((level) => ({
              value: level,
              label: thinkingLevelLabel(level),
            }))}
          />
        </Field>
      ) : null}
    </>
  );
}

/** The voice that reads replies aloud. */
export function VoiceRow({
  ids,
  voices,
  voiceId,
  onVoiceIdChange,
  disabled,
}: {
  ids: string;
  voices: ReadonlyArray<{ id: string; label: string }>;
  voiceId: string;
  onVoiceIdChange: (voiceId: string) => void;
  disabled?: boolean;
}) {
  const { t } = useLingui();
  return (
    <Field orientation="horizontal" className="min-h-12 justify-between gap-3">
      <FieldLabel htmlFor={`${ids}-voice`} className="font-normal text-foreground">
        <Trans>Voice</Trans>
      </FieldLabel>
      <OptionSelect
        id={`${ids}-voice`}
        className="w-fit max-w-2/3"
        value={voiceId}
        disabled={disabled}
        onValueChange={onVoiceIdChange}
        options={[
          { value: "", label: t`Account default` },
          ...voices.map((voice) => ({ value: voice.id, label: voice.label })),
        ]}
      />
    </Field>
  );
}

/** Optional per-bot cap on concurrent background helpers; blank inherits the global default. */
export function MaxParallelSubagentsRow({
  ids,
  value,
  defaultLimit,
  disabled,
  onValueChange,
  onCommit,
}: {
  ids: string;
  value: string;
  defaultLimit: number;
  disabled?: boolean;
  onValueChange: (value: string) => void;
  onCommit: (next: number | null) => void;
}) {
  const { t } = useLingui();
  const [validationError, setValidationError] = useState<string | null>(null);
  const inputId = `${ids}-max-parallel-subagents`;
  const hintId = `${ids}-max-parallel-subagents-hint`;

  function commit() {
    const trimmed = value.trim();
    if (!trimmed) {
      setValidationError(null);
      onCommit(null);
      return;
    }
    const parsed = Number(trimmed);
    if (
      !/^\d+$/.test(trimmed) ||
      !Number.isSafeInteger(parsed) ||
      parsed < BOT_MAX_PARALLEL_SUBAGENTS_MIN ||
      parsed > BOT_MAX_PARALLEL_SUBAGENTS_MAX
    ) {
      setValidationError(
        t`Enter a whole number from ${BOT_MAX_PARALLEL_SUBAGENTS_MIN} to ${BOT_MAX_PARALLEL_SUBAGENTS_MAX}, or leave blank to use the default (${defaultLimit}).`,
      );
      return;
    }
    setValidationError(null);
    onCommit(parsed);
  }

  return (
    <div className="py-1">
      <Field orientation="horizontal" className="min-h-12 justify-between gap-3">
        <FieldLabel htmlFor={inputId} className="font-normal text-foreground">
          <Trans>Max parallel subagents</Trans>
        </FieldLabel>
        <Input
          id={inputId}
          type="number"
          inputMode="numeric"
          min={BOT_MAX_PARALLEL_SUBAGENTS_MIN}
          max={BOT_MAX_PARALLEL_SUBAGENTS_MAX}
          step={1}
          value={value}
          placeholder={t`Default (${defaultLimit})`}
          aria-describedby={hintId}
          aria-invalid={validationError ? true : undefined}
          disabled={disabled}
          className="w-28 text-right tabular-nums"
          onChange={(e) => {
            onValueChange(e.target.value);
            if (validationError) setValidationError(null);
          }}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.currentTarget.blur();
            }
          }}
        />
      </Field>
      {validationError ? (
        <FieldError id={hintId} className="pb-1">
          {validationError}
        </FieldError>
      ) : (
        <p id={hintId} className="pb-1 text-caption text-muted-foreground">
          <Trans>
            Blank inherits global default ({defaultLimit}). Allowed:{" "}
            {BOT_MAX_PARALLEL_SUBAGENTS_MIN} to {BOT_MAX_PARALLEL_SUBAGENTS_MAX}.
          </Trans>
        </p>
      )}
    </div>
  );
}

/** Whether the Space shares one chat with the bot, or each member gets a private one. */
export function ConversationModeRow({
  ids,
  mode,
  disabled,
  onModeChange,
}: {
  ids: string;
  mode: ConversationMode;
  disabled: boolean;
  onModeChange: (mode: ConversationMode) => void;
}) {
  const { t } = useLingui();
  // A switch changes where every member's next message goes, so it is confirmed once here.
  const [confirming, setConfirming] = useState<ConversationMode | null>(null);
  return (
    <div className="py-2">
      <Field orientation="horizontal" className="min-h-10 justify-between gap-3">
        <FieldLabel htmlFor={`${ids}-conversations`} className="font-normal text-foreground">
          <Trans>Conversations</Trans>
        </FieldLabel>
        <OptionSelect
          id={`${ids}-conversations`}
          className="w-fit max-w-2/3"
          value={mode}
          disabled={disabled}
          onValueChange={(next) => {
            if (next !== mode) setConfirming(next);
          }}
          options={[
            { value: "shared", label: t`Shared` },
            { value: "private", label: t`Private per member` },
          ]}
        />
      </Field>
      {confirming ? (
        <ConfirmDialog
          variant="default"
          onCancel={() => setConfirming(null)}
          title={confirming === "private" ? t`Make chats private?` : t`Make chats shared?`}
          description={
            confirming === "private"
              ? t`Each member gets their own chat and computer.`
              : t`Private chats stay private.`
          }
          confirmLabel={confirming === "private" ? t`Make private` : t`Make shared`}
          onConfirm={() => {
            setConfirming(null);
            onModeChange(confirming);
          }}
        />
      ) : null}
    </div>
  );
}

export function DescriptionGroup({
  ids,
  description,
  onDescriptionChange,
  onCommit,
  disabled,
}: {
  ids: string;
  description: string;
  onDescriptionChange: (description: string) => void;
  /** Saves the description when the field loses focus. */
  onCommit: () => void;
  disabled?: boolean;
}) {
  const { t } = useLingui();
  return (
    <PanelSection label={t`How other bots see it`}>
      <Textarea
        id={`${ids}-description`}
        aria-label={t`How other bots see it`}
        value={description}
        maxLength={BOT_DESCRIPTION_MAX_LENGTH}
        disabled={disabled}
        onChange={(e) => onDescriptionChange(e.target.value)}
        onBlur={onCommit}
        placeholder={t`What this bot is for`}
        rows={2}
        className="min-h-16 max-h-96 resize-none field-sizing-content"
      />
    </PanelSection>
  );
}

export function ToolsGroup({
  ids,
  disabledBuiltinTools,
  onDisable,
  onEnable,
  disabled,
}: {
  ids: string;
  disabledBuiltinTools: string[];
  onDisable: (name: string) => void;
  onEnable: (name: string) => void;
  disabled?: boolean;
}) {
  const { t } = useLingui();
  return (
    <PanelSection label={t`Tools`}>
      <section data-testid="bot-settings-tools">
        <div className="space-y-2 [&>*]:mt-0">
          <div>
            <OptionSelect
              id={`${ids}-disabled-tools`}
              aria-label={t`Disable a tool`}
              value=""
              disabled={disabled}
              onValueChange={(name) => {
                if (name) onDisable(name);
              }}
              options={[
                { value: "", label: t`Disable a tool` },
                ...BUILTIN_TOOL_NAMES.filter((name) => !disabledBuiltinTools.includes(name)).map(
                  (name) => ({ value: name, label: humanizeTool(name) }),
                ),
              ]}
            />
          </div>
          {disabledBuiltinTools.map((toolName) => (
            <div
              key={toolName}
              className="flex min-h-11 items-center justify-between gap-3 text-body"
            >
              <span>{humanizeTool(toolName)}</span>
              <Button
                id={`${ids}-disabled-${toolName}`}
                variant="ghost"
                size="icon-xs"
                aria-label={t`Enable ${humanizeTool(toolName)}`}
                title={t`Enable ${humanizeTool(toolName)}`}
                disabled={disabled}
                onClick={() => onEnable(toolName)}
              >
                <X className="size-4" />
              </Button>
            </div>
          ))}
        </div>
      </section>
    </PanelSection>
  );
}
