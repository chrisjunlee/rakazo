import { Trans, useLingui } from "@lingui/react/macro";
import type {
  Bot,
  ComputerStatus,
  ThinkingLevel,
} from "@rakazo/contracts";
import {
  BOT_NAME_MAX_LENGTH,
  DEFAULT_MAX_PARALLEL_SUBAGENTS,
  isBuiltinToolName,
  resolveBotAvatarSet,
} from "@rakazo/contracts";
import { botModelKey, botModelPick, botModelState, composerDraftKey } from "@rakazo/core";
import { localizeModelEntry } from "@rakazo/i18n/model-provider";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  SectionHeading,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, MoreHorizontal, Plus, X } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { Suspense, useEffect, useId, useRef, useState } from "react";
import { BotEmailAddressField } from "../../../components/BotEmailAddressField";
import { BotMachineSettings } from "../../../components/computers/BotMachineSettings";
import { ComputerAwake } from "../../../components/computers/ComputerAwake";
import { ComputerHomeVersions } from "../../../components/computers/ComputerHomeVersions";
import { ErrorBoundary, lazyOverlay, SectionLoadFailed } from "../../../components/ErrorBoundary";
import { Notice } from "../../../components/Notice";
import { PagesList } from "../../../components/pages/PagesList";
import { BotNetworkCard } from "../../../components/vpn/BotNetworkCard";
import { VpnSwitchPromptBanner } from "../../../components/vpn/VpnSwitchPromptBanner";
import { botProfilePatch } from "../../../lib/bots/bot-profile-patch";
import { offerComposerText } from "../../../lib/composer/composer-draft";
import { lazyComponent } from "../../../lib/platform/preload-recovery";
import { useSpaceQueries } from "../../../lib/query/query";
import { errorText } from "../../../lib/query/user-error";
import { useMemberLimits } from "../../../lib/spaces/space-policy";
import { useLab } from "../../../lib/use-lab";
import { ROUTINE_PREVIEW_COUNT, RoutineList } from "../../routines/RoutineList";
import { ComputerVpnPopover } from "../computer-vpn-control";
import { PanelHeader } from "../panel-header";
import type { ComputerVpnController } from "../use-computer-vpn";
import { isBotVpnBroken, vpnOutageLabel } from "../use-computer-vpn";
import { AvatarStudioPopover } from "./avatar-studio-popover";
import { BotAccessSection } from "./bot-access-section";
import { BotModelLabel, InlineProfileField } from "./bot-inline-profile-field";
import {
  advancedValues,
  type BotSettingsSavePatch,
  botValuesSnapshot,
  changedBotSettings,
  DIRECT_SAVE_KEYS,
  NO_CATALOG,
  NO_CREDENTIALS,
  sameStringList,
} from "./bot-panel-state";
import {
  ComputerHostHeader,
  ConversationModeRow,
  DescriptionGroup,
  MaxParallelSubagentsRow,
  ModelRow,
  PanelSection,
  SettingsCard,
  SwitchRow,
  ToolsGroup,
  VoiceRow,
} from "./bot-settings-sections";
import { BrowserProfileSetting } from "./browser-profile-setting";
import { BrowserRoutingSetting } from "./browser-routing-setting";
import { InstructionSettings } from "./instruction-settings";
import { MeetingSpeechSettings } from "./meeting-speech-settings";
import { MemorySuggestionsSection } from "./memory-suggestions-section";

const ScratchpadSection = lazyComponent(() =>
  import("../../space/ScratchpadSection").then((module) => module.ScratchpadSection),
);

const KnowledgeSection = lazyComponent(() =>
  import("../../space/KnowledgeSection").then((module) => module.KnowledgeSection),
);
const ShareBotTemplateDialog = lazyOverlay(() =>
  import("../../../components/bot-templates/share-bot-template-dialog").then(
    (module) => module.ShareBotTemplateDialog,
  ),
);

/** The panel itself, or one of its whole lists. */
export type BotPanelView = "settings" | "routines" | "pages";

/**
 * A bot's panel: its profile, then its computer, routines and pages, then its settings, with the
 * rarely changed ones folded away.
 */
export function BotSettings({
  bot,
  view = "settings",
  onViewChange,
  onClose,
  computer,
  computerHost,
  computerStatus,
  usage,
  vpn,
  routines,
  onSave,
  onComputerChanged,
  onExport,
  onClear,
  onConnectProvider,
  focusModel = 0,
}: {
  bot: Bot;
  view?: BotPanelView;
  onViewChange?: (view: BotPanelView) => void;
  onClose?: () => void;
  computer?: ReactNode;
  computerHost?: ComputerStatus["host"];
  computerStatus?: ComputerStatus;
  /** The computer's resource reading, shown as compact chips beside the name. */
  usage?: ReactNode;
  vpn?: ComputerVpnController;
  routines?: Omit<ComponentProps<typeof RoutineList>, "preview">;
  focusModel?: number;
  onSave: (patch: BotSettingsSavePatch) => Promise<void>;
  onComputerChanged?: () => void;
  onExport: () => Promise<void>;
  onClear: () => void;
  /** Opens Settings → Models directly on a local CLI provider's setup form. */
  onConnectProvider?: (provider: string) => void;
}) {
  const { t } = useLingui();
  const ids = useId();
  const modelRef = useRef<HTMLDivElement>(null);
  const machinePickerRef = useRef<HTMLDivElement>(null);
  // A model deep link opens Settings, then focuses the model once Settings is shown: a control
  // inside a hidden section cannot take focus.
  useEffect(() => {
    if (!focusModel || view !== "settings") return;
    modelRef.current?.scrollIntoView?.({ block: "nearest" });
    modelRef.current?.querySelector<HTMLElement>('[id$="-model"]')?.focus();
  }, [view, focusModel]);
  const [name, setName] = useState(bot.name);
  const savedNameRef = useRef(bot.name);
  const [description, setDescription] = useState(bot.description);
  // A roster refresh can skip replacing bots while a reorder is in flight, so
  // this prop keeps the description from when the panel opened. Later saves
  // compare against the description last saved here; otherwise a model or
  // voice change treats that stale text as an edit and overwrites instructions.
  const savedDescriptionRef = useRef(bot.description ?? "");
  const [color, setColor] = useState(bot.color);
  const [avatarSet, setAvatarSet] = useState(() => resolveBotAvatarSet(bot.avatarSet));
  const [notifyOnFinish, setNotifyOnFinish] = useState(bot.notifyOnFinish ?? true);
  const acceptedAutomatic = useRef({
    color: bot.color,
    avatarSet: resolveBotAvatarSet(bot.avatarSet),
    notifyOnFinish: bot.notifyOnFinish ?? true,
  });
  const automaticRevision = useRef({ color: 0, avatarSet: 0, notifyOnFinish: 0 });
  const [computerMode, setComputerMode] = useState(bot.computerMode);
  const [autoSpeak, setAutoSpeak] = useState(bot.autoSpeak);
  const [crossSpaceCommunication, setCrossSpaceCommunication] = useState(
    bot.crossSpaceCommunication ?? true,
  );
  useEffect(
    () => setCrossSpaceCommunication(bot.crossSpaceCommunication ?? true),
    [bot.crossSpaceCommunication],
  );
  const [dailyCheckIns, setDailyCheckIns] = useState(bot.dailyCheckIns ?? true);
  useEffect(() => setDailyCheckIns(bot.dailyCheckIns ?? true), [bot.dailyCheckIns]);
  const [fleetManagement, setFleetManagement] = useState(bot.fleetManagement);
  useEffect(() => setFleetManagement(bot.fleetManagement), [bot.fleetManagement]);
  const briefUpdatesLab = useLab("brief_updates");
  const [replyMode, setReplyMode] = useState(bot.replyMode);
  useEffect(() => setReplyMode(bot.replyMode), [bot.replyMode]);
  const [browserProfileMode, setBrowserProfileMode] = useState<"shared" | "isolated">(
    bot.browserProfileMode ?? "shared",
  );
  useEffect(
    () => setBrowserProfileMode(bot.browserProfileMode ?? "shared"),
    [bot.browserProfileMode],
  );
  const [maxParallelSubagentsInput, setMaxParallelSubagentsInput] = useState(
    bot.maxParallelSubagents != null ? String(bot.maxParallelSubagents) : "",
  );
  useEffect(
    () =>
      setMaxParallelSubagentsInput(
        bot.maxParallelSubagents != null ? String(bot.maxParallelSubagents) : "",
      ),
    [bot.maxParallelSubagents],
  );
  const [conversationMode, setConversationMode] = useState(bot.conversationMode);
  useEffect(() => setConversationMode(bot.conversationMode), [bot.conversationMode]);
  // A setting this panel no longer offers still shows while the bot has it changed from the
  // default, so it can be put back. Decided once, so the row stays to undo a change.
  const changedNow = changedBotSettings(bot);
  // Once shown, a row stays, so newer bot data can reveal one but never hide one mid-edit.
  const [changedBefore, setChangedBefore] = useState(changedNow);
  const changed = {
    readAloud: changedBefore.readAloud || changedNow.readAloud,
    dailyCheckIns: changedBefore.dailyCheckIns || changedNow.dailyCheckIns,
    crossSpaceCommunication:
      changedBefore.crossSpaceCommunication || changedNow.crossSpaceCommunication,
    tools: changedBefore.tools || changedNow.tools,
    replyMode: changedBefore.replyMode || changedNow.replyMode,
  };
  if (
    Object.entries(changed).some(([key, on]) => on !== changedBefore[key as keyof typeof changed])
  )
    setChangedBefore(changed);
  const [sharing, setSharing] = useState(false);
  const [claimingEmail, setClaimingEmail] = useState(false);
  const [voiceId, setVoiceId] = useState(bot.voiceId ?? "");
  const [modelKey, setModelKey] = useState(botModelKey(bot));
  const [thinkingLevel, setThinkingLevel] = useState(bot.thinkingLevel ?? "");
  const [disabledBuiltinTools, setDisabledBuiltinTools] = useState<string[]>(
    bot.disabledBuiltinTools ?? [],
  );
  // The list on screen is updated before the save returns. This stays on the
  // last list the server accepted so a rejection can undo that preview.
  const persistedDisabledToolsRef = useRef(disabledBuiltinTools);
  const serverDisabledToolsRef = useRef(disabledBuiltinTools);
  const pendingSavesRef = useRef(0);
  useEffect(() => {
    const next = bot.disabledBuiltinTools ?? [];
    if (serverDisabledToolsRef.current === next) return;
    serverDisabledToolsRef.current = next;
    persistedDisabledToolsRef.current = next;
    if (pendingSavesRef.current === 0) setDisabledBuiltinTools(next);
  }, [bot.disabledBuiltinTools]);
  // Shared with the model and voice settings, so a revisit paints at once and refreshes behind.
  const queries = useSpaceQueries();
  const refresh = { refetchOnMount: "always" } as const;
  const voices = useQuery({ ...queries.voice.voices.queryOptions({ input: {} }), ...refresh }).data;
  const credentialsQuery = useQuery({ ...queries.models.credentials.queryOptions(), ...refresh });
  const catalogQuery = useQuery({ ...queries.models.list.queryOptions(), ...refresh });
  const meQuery = useQuery({ ...queries.me.queryOptions(), ...refresh });
  const credentials = credentialsQuery.data ?? NO_CREDENTIALS;
  const catalog = catalogQuery.data ?? NO_CATALOG;
  const me = meQuery.data ?? null;
  // A failed catalog load must not clear an existing thinkingLevel override on save.
  const modelMetaReady =
    credentialsQuery.data !== undefined &&
    catalogQuery.data !== undefined &&
    meQuery.data !== undefined;
  const [saving, setSaving] = useState(false);
  const [savedAdvanced, setSavedAdvanced] = useState(() => JSON.stringify(advancedValues(bot)));
  const advancedSnapshot = JSON.stringify([
    modelKey,
    thinkingLevel,
    computerMode,
    autoSpeak,
    voiceId,
  ]);
  const [error, setError] = useState<string | null>(null);
  const saveQueueRef = useRef(Promise.resolve());
  const executeSaveRef = useRef<
    (
      patchOverrides?: BotSettingsSavePatch & { baseDisabledBuiltinTools?: string[] },
      revisions?: { color: number; avatarSet: number; notifyOnFinish: number },
    ) => Promise<void>
  >(async () => undefined);
  // The panel can open on a cached bot, and the bot can change elsewhere while it is open. Every
  // field not edited since follows. During a save, wait for it to finish.
  const latest = advancedValues(bot);
  const botValues = botValuesSnapshot(bot);
  const shownValuesRef = useRef(botValues);
  useEffect(() => {
    if (saving || botValues === shownValuesRef.current) return;
    shownValuesRef.current = botValues;
    if (name.trim() === savedNameRef.current.trim()) setName(bot.name);
    savedNameRef.current = bot.name;
    if (description.trim() === savedDescriptionRef.current) setDescription(bot.description);
    savedDescriptionRef.current = bot.description ?? "";
    const accepted = acceptedAutomatic.current;
    const nextNotify = bot.notifyOnFinish ?? true;
    if (color === accepted.color) setColor(bot.color);
    const nextAvatarSet = resolveBotAvatarSet(bot.avatarSet);
    if (avatarSet === accepted.avatarSet) setAvatarSet(nextAvatarSet);
    if (notifyOnFinish === accepted.notifyOnFinish) setNotifyOnFinish(nextNotify);
    acceptedAutomatic.current = {
      color: bot.color,
      avatarSet: nextAvatarSet,
      notifyOnFinish: nextNotify,
    };
    const saved = JSON.parse(savedAdvanced) as unknown[];
    if (modelKey === saved[0]) setModelKey(latest[0]);
    if (thinkingLevel === saved[1]) setThinkingLevel(latest[1]);
    if (computerMode === saved[2]) setComputerMode(latest[2]);
    if (autoSpeak === saved[3]) setAutoSpeak(latest[3]);
    if (voiceId === saved[4]) setVoiceId(latest[4]);
    setSavedAdvanced(JSON.stringify(latest));
  }, [botValues, saving]);

  const {
    selectedModel,
    selectedName,
    selectedMark,
    shownKey,
    choices: modelChoices,
    connectableCliProviders,
    thinkingLevels: thinkingOptions,
    defaultThinkingLevel,
    pickedModelKey,
    savedThinkingLevel,
  } = botModelState({
    credentials,
    catalog: catalog.map(localizeModelEntry),
    me,
    modelKey,
  });
  const lockedModel = useMemberLimits().model;
  const lockedModelLabel = lockedModel
    ? (catalog
        .map(localizeModelEntry)
        .find(
          (entry) => entry.provider === lockedModel.provider && entry.id === lockedModel.modelId,
        )?.label ?? lockedModel.modelId)
    : undefined;
  const currentModelLabel = lockedModelLabel ?? selectedName;

  async function executeSave(
    patchOverrides?: BotSettingsSavePatch & { baseDisabledBuiltinTools?: string[] },
    revisions?: { color: number; avatarSet: number; notifyOnFinish: number },
  ) {
    try {
      setSaving(true);
      setError(null);
      for (const key of DIRECT_SAVE_KEYS) {
        if (patchOverrides?.[key] !== undefined) {
          await onSave({ [key]: patchOverrides[key] });
          return;
        }
      }
      const selected = selectedModel;
      const nextName = (patchOverrides?.name !== undefined ? patchOverrides.name : name).trim();
      const nextDescription = (
        patchOverrides?.description !== undefined ? patchOverrides.description : description
      ).trim();
      const nextColor = patchOverrides?.color !== undefined ? patchOverrides.color : color;
      const nextAvatarSet = patchOverrides?.avatarSet ?? avatarSet;
      const nextNotify =
        patchOverrides?.notifyOnFinish !== undefined
          ? patchOverrides.notifyOnFinish
          : notifyOnFinish;

      if (nextName) setName(nextName);
      setDescription(nextDescription);
      const held = JSON.parse(savedAdvanced) as ReturnType<typeof advancedValues>;
      // A model the Space locks is not the bot's to change.
      const modelChanged = !lockedModel && modelKey !== held[0];
      const thinkingChanged =
        !lockedModel && thinkingOptions.length > 0 && thinkingLevel !== held[1];
      const level = (thinkingOptions.length ? thinkingLevel || null : null) as ThinkingLevel | null;
      // Only what changed here goes out, so a setting changed elsewhere is not put back.
      const patch = {
        ...(nextName && nextName !== savedNameRef.current.trim() ? { name: nextName } : {}),
        ...botProfilePatch(savedDescriptionRef.current, nextDescription),
        // Unchanged color stays off the wire so a legacy named value cannot fail a name save.
        ...(nextColor !== acceptedAutomatic.current.color ? { color: nextColor } : {}),
        ...(patchOverrides?.avatarSet !== undefined ||
        nextAvatarSet !== acceptedAutomatic.current.avatarSet
          ? { avatarSet: nextAvatarSet }
          : {}),
        ...(patchOverrides?.notifyOnFinish !== undefined ||
        nextNotify !== acceptedAutomatic.current.notifyOnFinish
          ? { notifyOnFinish: nextNotify }
          : {}),
        ...(computerMode !== held[2] ? { computerMode } : {}),
        ...(autoSpeak !== held[3] ? { autoSpeak } : {}),
        ...(voiceId !== held[4] ? { voiceId: voiceId || null } : {}),
        ...(modelChanged
          ? {
              modelProvider: selected?.provider ?? null,
              modelId: selected?.modelId ?? null,
              modelCredentialId: selected?.credentialId ?? null,
            }
          : {}),
        ...(modelMetaReady && (modelChanged || thinkingChanged) ? { thinkingLevel: level } : {}),
      };
      const requestedTools = patchOverrides?.disabledBuiltinTools;
      const baseTools = patchOverrides?.baseDisabledBuiltinTools ?? [];
      // Preserve this edit's additions/removals against any refreshed server list.
      // Retry if a refresh arrives while the request is in flight.
      for (;;) {
        const serverTools = serverDisabledToolsRef.current;
        const nextTools =
          requestedTools === undefined
            ? undefined
            : [
                ...persistedDisabledToolsRef.current.filter(
                  (name) => !baseTools.includes(name) || requestedTools.includes(name),
                ),
                ...requestedTools.filter(
                  (name) =>
                    !baseTools.includes(name) && !persistedDisabledToolsRef.current.includes(name),
                ),
              ];
        // Unrelated saves omit the list, preserving changes from other sessions.
        await onSave({
          ...patch,
          ...(nextTools !== undefined ? { disabledBuiltinTools: nextTools } : {}),
        });
        if (nextTools === undefined) break;
        if (
          serverTools !== serverDisabledToolsRef.current &&
          !sameStringList(nextTools, serverDisabledToolsRef.current)
        )
          continue;
        persistedDisabledToolsRef.current = nextTools;
        break;
      }
      acceptedAutomatic.current = {
        color: nextColor,
        avatarSet: nextAvatarSet,
        notifyOnFinish: nextNotify,
      };
      if (nextName) savedNameRef.current = nextName;
      savedDescriptionRef.current = nextDescription;
      setSavedAdvanced(JSON.stringify([modelKey, thinkingLevel, computerMode, autoSpeak, voiceId]));
    } catch (err) {
      if (
        patchOverrides?.color !== undefined &&
        revisions?.color === automaticRevision.current.color
      )
        setColor(acceptedAutomatic.current.color);
      if (
        patchOverrides?.avatarSet !== undefined &&
        revisions?.avatarSet === automaticRevision.current.avatarSet
      )
        setAvatarSet(acceptedAutomatic.current.avatarSet);
      if (
        patchOverrides?.notifyOnFinish !== undefined &&
        revisions?.notifyOnFinish === automaticRevision.current.notifyOnFinish
      )
        setNotifyOnFinish(acceptedAutomatic.current.notifyOnFinish);
      if (patchOverrides?.crossSpaceCommunication !== undefined)
        setCrossSpaceCommunication(!patchOverrides.crossSpaceCommunication);
      if (patchOverrides?.dailyCheckIns !== undefined)
        setDailyCheckIns(!patchOverrides.dailyCheckIns);
      if (patchOverrides?.fleetManagement !== undefined)
        setFleetManagement(!patchOverrides.fleetManagement);
      if (patchOverrides?.replyMode !== undefined)
        setReplyMode(patchOverrides.replyMode === "messages" ? "chat" : "messages");
      if (patchOverrides?.conversationMode !== undefined)
        setConversationMode(patchOverrides.conversationMode === "private" ? "shared" : "private");
      if (patchOverrides?.browserProfileMode !== undefined)
        setBrowserProfileMode(
          patchOverrides.browserProfileMode === "isolated" ? "shared" : "isolated",
        );
      if (patchOverrides?.maxParallelSubagents !== undefined)
        setMaxParallelSubagentsInput(
          bot.maxParallelSubagents != null ? String(bot.maxParallelSubagents) : "",
        );
      // A refused model, computer or voice change goes back to what the server still holds.
      if (!patchOverrides) {
        const saved = JSON.parse(savedAdvanced) as ReturnType<typeof advancedValues>;
        setModelKey(saved[0]);
        setThinkingLevel(saved[1]);
        setComputerMode(saved[2]);
        setAutoSpeak(saved[3]);
        setVoiceId(saved[4]);
      }
      setError(errorText(err, t`Could not save`));
    } finally {
      pendingSavesRef.current -= 1;
      if (pendingSavesRef.current === 0) {
        setDisabledBuiltinTools([...persistedDisabledToolsRef.current]);
      }
      setSaving(pendingSavesRef.current > 0);
    }
  }
  executeSaveRef.current = executeSave;

  function disableBuiltinTool(raw: string) {
    const name = raw.trim();
    if (!name) return;
    if (!isBuiltinToolName(name)) return;
    setError(null);
    if (disabledBuiltinTools.includes(name)) return;
    const next = [...disabledBuiltinTools, name];
    setDisabledBuiltinTools(next);
    void enqueueSave({ disabledBuiltinTools: next });
  }

  function enqueueSave(patchOverrides?: BotSettingsSavePatch) {
    // Serialize auto-saves so an older in-flight request cannot
    // finish after a newer one and clobber fields. Always call through a ref so
    // queued work reads the latest field values, not a stale render closure.
    pendingSavesRef.current += 1;
    if (patchOverrides?.color !== undefined) automaticRevision.current.color += 1;
    if (patchOverrides?.avatarSet !== undefined) automaticRevision.current.avatarSet += 1;
    if (patchOverrides?.notifyOnFinish !== undefined) automaticRevision.current.notifyOnFinish += 1;
    const revisions = { ...automaticRevision.current };
    const queuedPatch =
      patchOverrides?.disabledBuiltinTools === undefined
        ? patchOverrides
        : {
            ...patchOverrides,
            baseDisabledBuiltinTools: [...persistedDisabledToolsRef.current],
          };
    saveQueueRef.current = saveQueueRef.current
      .catch(() => undefined)
      .then(() => executeSaveRef.current(queuedPatch, revisions));
    return saveQueueRef.current;
  }

  // The model, thinking level, computer and voice save as soon as one of them changes.
  useEffect(() => {
    if (advancedSnapshot !== savedAdvanced) void enqueueSave();
  }, [advancedSnapshot]);

  const email = useQuery(queries.bots.emailAddress.queryOptions({ input: { botId: bot.id } })).data;
  const canGenerateAvatar = useQuery(queries.botAvatars.generation.queryOptions()).data?.available;
  const askForPictures = () => {
    offerComposerText(
      composerDraftKey({ botId: bot.id }),
      t`Make four options for your profile picture, all at once, and show them to me. Base them on what you do. When I pick one, set it as your picture.`,
    );
    onClose?.();
  };
  const routineCount = routines?.routines.length ?? 0;
  const effectiveComputerHost = computerHost ?? computerStatus?.host;
  const botVpn = vpn?.overview?.supported ? vpn.overview.bots[bot.id] : undefined;
  const vpnConfigured = Boolean(botVpn || (vpn?.overview?.supported && (vpn.overview.profiles?.length ?? 0) > 0));
  const vpnOutage =
    vpn?.overview?.supported && isBotVpnBroken(botVpn) && botVpn
      ? { status: botVpn, label: vpnOutageLabel(botVpn, vpn.overview) }
      : null;
  const headerButtons = (
    <Button variant="floating" size="icon-lg" aria-label={t`Close panel`} onClick={onClose}>
      <X className="size-4.5" strokeWidth={1.75} />
    </Button>
  );

  const canEdit = bot.canEdit ?? true;
  const canManageAccess = bot.canManageAccess ?? false;
  return (
    <div data-testid="bot-settings">
      {view !== "settings" ? (
        <PanelHeader>
          <Button
            variant="floating"
            size="icon-lg"
            aria-label={t`Back`}
            onClick={() => onViewChange?.("settings")}
          >
            <ChevronLeft className="size-4.5 rtl:rotate-180" strokeWidth={1.75} />
          </Button>
          <div className="text-body-lg font-medium text-foreground">
            {view === "routines" ? <Trans>Routines</Trans> : <Trans>Pages</Trans>}
          </div>
          {headerButtons}
        </PanelHeader>
      ) : null}
      {view === "routines" && routines ? <RoutineList {...routines} /> : null}
      {view === "pages" ? <PagesList botId={bot.id} /> : null}
      {/* Stays mounted so drafts and the open sections survive a visit to a whole list. */}
      <div hidden={view !== "settings"}>
        <PanelHeader actionsOnly>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={<Button variant="floating" size="icon-lg" aria-label={t`More actions`} />}
            >
              <MoreHorizontal className="size-4.5" strokeWidth={1.75} />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              {email && !email.address && !claimingEmail ? (
                <DropdownMenuItem onClick={() => setClaimingEmail(true)}>
                  <Trans>Get an email address</Trans>
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem
                onClick={() => {
                  setError(null);
                  onExport().catch((err: unknown) => setError(errorText(err)));
                }}
              >
                <Trans>Export</Trans>
              </DropdownMenuItem>
              {me?.templateSharingEnabled && bot.ownerId === me.userId ? (
                <DropdownMenuItem onClick={() => setSharing(true)}>
                  <Trans>Share as template</Trans>
                </DropdownMenuItem>
              ) : null}
              {canEdit || bot.conversationMode === "private" ? (
                <DropdownMenuItem variant="destructive" onClick={onClear}>
                  <Trans>Clear conversation</Trans>
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
          {headerButtons}
        </PanelHeader>
        <div
          data-testid="bot-profile-header"
          className="flex flex-col items-center pb-5 text-center"
        >
          <div className="flex justify-center pb-4">
            <AvatarStudioPopover
              value={color}
              name={name}
              identity={bot.id}
              status={bot.status}
              size={76}
              onGenerate={canGenerateAvatar ? askForPictures : undefined}
              avatarSet={avatarSet}
              disabled={!canEdit}
              onChange={(newColor, nextAvatarSet) => {
                setColor(newColor);
                if (nextAvatarSet !== undefined) setAvatarSet(nextAvatarSet);
                void enqueueSave({
                  color: newColor,
                  ...(nextAvatarSet !== undefined ? { avatarSet: nextAvatarSet } : {}),
                });
              }}
            />
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <InlineProfileField
              label={t`Name`}
              editLabel={t`Edit name`}
              value={name}
              maxLength={BOT_NAME_MAX_LENGTH}
              className="text-heading2 font-semibold"
              disabled={!canEdit}
              onCommit={(value) => {
                if (!value.trim()) return;
                setName(value.trim());
                void enqueueSave({ name: value });
              }}
            />
            {usage}
          </div>
          {currentModelLabel ? (
            <BotModelLabel
              label={currentModelLabel}
              mark={lockedModel ? undefined : selectedMark}
            />
          ) : null}
          {email && (email.address || claimingEmail) ? (
            <div data-testid="bot-email" className="mt-2 w-full max-w-sm text-left">
              <BotEmailAddressField
                bot={{ id: bot.id, name }}
                domain={email.domain}
                address={email.address}
              />
            </div>
          ) : null}
        </div>
        <div className="space-y-6">
          {vpn &&
          botVpn &&
          vpn.overview?.pendingPrompts?.some((p) => p.computerId === botVpn.computerId) ? (
            <VpnSwitchPromptBanner
              prompt={vpn.overview.pendingPrompts.find((p) => p.computerId === botVpn.computerId)!}
              botName={bot.name}
              vpn={vpn}
            />
          ) : vpnOutage && vpn ? (
            <div data-testid="bot-panel-vpn-alert" className="space-y-2">
              <Notice tone={vpnOutage.status.state === "blocked" ? "error" : "warning"}>
                {vpnOutage.status.state === "blocked"
                  ? `VPN stopped working${vpnOutage.label ? ` (${vpnOutage.label})` : ""}. Kill Switch blocked internet.`
                  : `VPN dropped${vpnOutage.label ? ` (${vpnOutage.label})` : ""}. Traffic fell back to direct connection.`}
              </Notice>
              <div className="flex flex-wrap gap-2">
                <ComputerVpnPopover
                  botId={bot.id}
                  botName={bot.name}
                  vpn={vpn}
                  side="left"
                  align="start"
                  trigger={
                    <Button variant="outline" size="sm">
                      Change VPN
                    </Button>
                  }
                />
                {vpn.openVpnSettings ? (
                  <Button variant="ghost" size="sm" onClick={vpn.openVpnSettings}>
                    VPN settings
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
          {computer ? (
            <PanelSection
              label={
                <ComputerHostHeader
                  host={effectiveComputerHost}
                  overrides={bot.computerOverrides}
                  onChangeMachine={() => {
                    machinePickerRef.current?.scrollIntoView?.({ block: "nearest" });
                    machinePickerRef.current?.querySelector<HTMLElement>('[id$="-machine"]')?.focus();
                  }}
                />
              }
            >
              {computer}
            </PanelSection>
          ) : null}
          {vpn && botVpn ? (
            <PanelSection label="Network">
              <BotNetworkCard
                botId={bot.id}
                vpn={vpn}
                changeVpn={
                  vpnOutage
                    ? undefined
                    : (trigger) => (
                        <ComputerVpnPopover
                          botId={bot.id}
                          botName={bot.name}
                          vpn={vpn}
                          side="left"
                          align="start"
                          trigger={trigger}
                        />
                      )
                }
              />
            </PanelSection>
          ) : null}
          {routines ? (
            <PanelSection
              label={
                routineCount > ROUTINE_PREVIEW_COUNT ? (
                  <button
                    type="button"
                    onClick={() => onViewChange?.("routines")}
                    className="flex items-center gap-1 rounded-sm outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Trans>Routines</Trans>
                    <ChevronRight aria-hidden="true" className="size-3.5 rtl:rotate-180" />
                  </button>
                ) : (
                  <Trans>Routines</Trans>
                )
              }
              action={
                routineCount > 0 && canEdit ? (
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    data-testid="routine-create-button"
                    aria-label={t`Create routine`}
                    onClick={routines.onCreate}
                  >
                    <Plus className="size-4" />
                  </Button>
                ) : null
              }
            >
              <RoutineList {...routines} preview />
            </PanelSection>
          ) : null}
          <PagesList botId={bot.id} preview={{ onOpenAll: () => onViewChange?.("pages") }} />
        </div>
        <ErrorBoundary fallback={<SectionLoadFailed />}>
          <Suspense fallback={null}>
            <ScratchpadSection botId={bot.id} conversationMode={bot.conversationMode} />
          </Suspense>
        </ErrorBoundary>
        <MemorySuggestionsSection key={bot.id} botId={bot.id} />
        <div className="mt-6" data-testid="bot-settings-advanced">
          <SectionHeading variant="label" className="flex min-h-6 items-center">
            <Trans>Settings</Trans>
          </SectionHeading>
          <div id={`${ids}-settings`} className="space-y-6 pt-2">
            <SettingsCard>
              <ModelRow
                ids={ids}
                containerRef={modelRef}
                locked={lockedModelLabel}
                choices={modelChoices}
                connectProviders={connectableCliProviders}
                onConnectProvider={onConnectProvider}
                value={shownKey}
                onModelChange={(key) => {
                  const picked = pickedModelKey(key);
                  if (picked === undefined) return;
                  const targetLevels = botModelState({
                    credentials,
                    catalog: catalog.map(localizeModelEntry),
                    me,
                    modelKey: picked,
                  }).thinkingLevels;
                  const nextThinking = botModelPick(picked, {
                    thinkingLevel: (thinkingLevel || null) as ThinkingLevel | null,
                    supportedThinkingLevels: targetLevels,
                  }).thinkingLevel;
                  setModelKey(picked);
                  setThinkingLevel(nextThinking ?? "");
                }}
                thinkingOptions={thinkingOptions}
                thinkingLevel={(thinkingLevel || defaultThinkingLevel) as ThinkingLevel}
                onThinkingLevelChange={(level) =>
                  setThinkingLevel(savedThinkingLevel(level as ThinkingLevel) ?? "")
                }
                disabled={saving || !canEdit}
              />
              <SwitchRow
                id={`${ids}-notify-finish`}
                label={<Trans>Notifications</Trans>}
                checked={notifyOnFinish}
                disabled={saving || !canEdit}
                onChange={(checked) => {
                  setNotifyOnFinish(checked);
                  void enqueueSave({ notifyOnFinish: checked });
                }}
              />
              <SwitchRow
                id={`${ids}-own-computer`}
                label={<Trans>Own computer</Trans>}
                checked={computerMode === "dedicated"}
                disabled={saving || !canEdit || bot.access === "selected"}
                onChange={(checked) => setComputerMode(checked ? "dedicated" : "team")}
              />
              <BotMachineSettings
                bot={bot}
                computerHost={effectiveComputerHost}
                computerStatus={computerStatus}
                vpnConfigured={vpnConfigured}
                disabled={saving || !canEdit}
                pickerRef={machinePickerRef}
                onChanged={onComputerChanged}
              />
              {computerMode === "team" ? (
                <BrowserProfileSetting
                  id={ids}
                  botId={bot.id}
                  mode={browserProfileMode}
                  disabled={saving || !canEdit}
                  canEdit={canEdit}
                  onChange={(next) => {
                    setBrowserProfileMode(next);
                    void enqueueSave({ browserProfileMode: next });
                  }}
                />
              ) : null}
              {canEdit ? <ComputerAwake botId={bot.id} /> : null}
              <ComputerHomeVersions botId={bot.id} />
              <BrowserRoutingSetting key={bot.id} botId={bot.id} />
              {changed.readAloud ? (
                <SwitchRow
                  id={`${ids}-auto-speak`}
                  label={<Trans>Read replies aloud</Trans>}
                  checked={autoSpeak}
                  disabled={saving || !canEdit}
                  onChange={setAutoSpeak}
                />
              ) : null}
              {changed.readAloud && voices?.length ? (
                <VoiceRow
                  ids={ids}
                  voices={voices}
                  voiceId={voiceId}
                  disabled={saving || !canEdit}
                  onVoiceIdChange={setVoiceId}
                />
              ) : null}
              {changed.dailyCheckIns ? (
                <SwitchRow
                  id={`${ids}-daily-check-ins`}
                  label={<Trans>Daily check-ins on unfinished work</Trans>}
                  checked={dailyCheckIns}
                  disabled={saving || !canEdit}
                  onChange={(checked) => {
                    setDailyCheckIns(checked);
                    void enqueueSave({ dailyCheckIns: checked });
                  }}
                />
              ) : null}
              {changed.crossSpaceCommunication ? (
                <SwitchRow
                  id={`${ids}-cross-space`}
                  label={<Trans>Allow cross-space bot communication</Trans>}
                  checked={crossSpaceCommunication}
                  disabled={saving || !canEdit}
                  onChange={(checked) => {
                    setCrossSpaceCommunication(checked);
                    void enqueueSave({ crossSpaceCommunication: checked });
                  }}
                />
              ) : null}
              <SwitchRow
                id={`${ids}-fleet-management`}
                label={<Trans>Manage other bots</Trans>}
                checked={fleetManagement}
                disabled={saving || !canEdit}
                onChange={(checked) => {
                  setFleetManagement(checked);
                  void enqueueSave({ fleetManagement: checked });
                }}
              />
              <MaxParallelSubagentsRow
                ids={ids}
                value={maxParallelSubagentsInput}
                defaultLimit={me?.defaultMaxParallelSubagents ?? DEFAULT_MAX_PARALLEL_SUBAGENTS}
                disabled={saving || !canEdit}
                onValueChange={setMaxParallelSubagentsInput}
                onCommit={(next) => {
                  const current = bot.maxParallelSubagents ?? null;
                  if (next === current) return;
                  void enqueueSave({ maxParallelSubagents: next });
                }}
              />
              {changed.replyMode || briefUpdatesLab ? (
                <SwitchRow
                  id={`${ids}-brief-updates`}
                  label={<Trans>Reply in short texts</Trans>}
                  checked={replyMode === "messages"}
                  disabled={saving || !canEdit}
                  onChange={(checked) => {
                    const next = checked ? "messages" : "chat";
                    setReplyMode(next);
                    void enqueueSave({ replyMode: next });
                  }}
                />
              ) : null}
              {/* Only someone who can switch it sees a shared bot's choice; a private bot always says so. */}
              {bot.canChangeConversationMode || conversationMode === "private" ? (
                <ConversationModeRow
                  ids={ids}
                  mode={conversationMode}
                  disabled={saving || !bot.canChangeConversationMode}
                  onModeChange={(next) => {
                    setConversationMode(next);
                    void enqueueSave({ conversationMode: next });
                  }}
                />
              ) : null}
            </SettingsCard>
            <MeetingSpeechSettings botId={bot.id} canEdit={canEdit} />
            {canManageAccess ? (
              <BotAccessSection
                botId={bot.id}
                refreshKey={`${bot.computerMode ?? ""}:${bot.updatedAt}`}
                privateChats={bot.conversationMode === "private"}
              />
            ) : null}
            <InstructionSettings key={bot.id} bot={bot} canEdit={canEdit} />
            <ErrorBoundary fallback={<SectionLoadFailed />}>
              <Suspense fallback={null}>
                <KnowledgeSection
                  botId={bot.id}
                  privateChats={bot.conversationMode === "private"}
                  canEditBotMemory={canEdit}
                />
              </Suspense>
            </ErrorBoundary>
            <DescriptionGroup
              ids={ids}
              description={description}
              onDescriptionChange={setDescription}
              onCommit={() => void enqueueSave()}
              disabled={!canEdit}
            />
            {changed.tools ? (
              <ToolsGroup
                ids={ids}
                disabledBuiltinTools={disabledBuiltinTools}
                disabled={!canEdit}
                onDisable={disableBuiltinTool}
                onEnable={(toolName) => {
                  const next = disabledBuiltinTools.filter((entry) => entry !== toolName);
                  setDisabledBuiltinTools(next);
                  void enqueueSave({ disabledBuiltinTools: next });
                }}
              />
            ) : null}
          </div>
        </div>
        {error ? <p className="mt-2 text-body-sm text-destructive">{error}</p> : null}
      </div>
      {sharing ? (
        <Suspense fallback={null}>
          <ShareBotTemplateDialog botId={bot.id} onClose={() => setSharing(false)} />
        </Suspense>
      ) : null}
    </div>
  );
}
