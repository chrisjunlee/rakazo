import { Trans, useLingui } from "@lingui/react/macro";
import type {
  Bot,
  ComputerMachineDefaults,
  ComputerMachineDetail,
  ComputerMachineSummary,
  ComputerProviderDescriptor,
  ComputerResourceOverrides,
  ComputerStatus,
} from "@rakazo/contracts";
import {
  Badge,
  Button,
  Disclosure,
  Field,
  FieldLabel,
  Input,
  OptionSelect,
  Spinner,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  toast,
} from "@rakazo/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, X } from "lucide-react";
import type { RefObject } from "react";
import { useEffect, useId, useMemo, useState } from "react";
import { useSpaceQueries } from "../../lib/query/query";
import { rpc } from "../../lib/query/rpc";
import { errorText } from "../../lib/query/user-error";
import { Notice } from "../Notice";
import {
  BotMachineSwitchDialog,
  needsSwitchConfirmation,
  type BotMachineSwitchSaveFailed,
} from "./BotMachineSwitchDialog";
import { ComputerMachineForm } from "./ComputerMachineForm";

const DEFAULT_MACHINE_VALUE = "__default__";
const ADD_MACHINE_VALUE = "__add__";

type PendingSwitch = {
  targetMachineId: string | null;
  targetMachineName: string;
  sourceMachineName: string;
  overrides: ComputerResourceOverrides | null;
  promoteToDedicated: boolean;
  saveFailed: BotMachineSwitchSaveFailed | null;
};

type DrawerState =
  | { kind: "add"; providerId: string }
  | { kind: "edit"; machine: ComputerMachineSummary };

function sortProviders(
  providers: readonly ComputerProviderDescriptor[],
): ComputerProviderDescriptor[] {
  return [...providers].sort((left, right) => {
    const leftSelfHosted = Boolean(
      left.capabilities.allowPrivateUrls || left.fields.some((field) => field.format === "pem"),
    );
    const rightSelfHosted = Boolean(
      right.capabilities.allowPrivateUrls || right.fields.some((field) => field.format === "pem"),
    );
    if (leftSelfHosted && !rightSelfHosted) return -1;
    if (rightSelfHosted && !leftSelfHosted) return 1;
    return left.displayName.localeCompare(right.displayName);
  });
}

function normalizeOverridesDraft(draft: {
  cpuLimit: string;
  memoryLimit: string;
  computerImage: string;
}): ComputerResourceOverrides | null {
  const cpuLimit = draft.cpuLimit.trim();
  const memoryLimit = draft.memoryLimit.trim();
  const computerImage = draft.computerImage.trim();
  if (!cpuLimit && !memoryLimit && !computerImage) return null;
  return {
    ...(cpuLimit ? { cpuLimit } : {}),
    ...(memoryLimit ? { memoryLimit } : {}),
    ...(computerImage ? { computerImage } : {}),
  };
}

function overridesDraftFrom(overrides?: ComputerResourceOverrides | null) {
  return {
    cpuLimit: overrides?.cpuLimit ?? "",
    memoryLimit: overrides?.memoryLimit ?? "",
    computerImage: overrides?.computerImage ?? "",
  };
}

function sameOverrides(
  left: ComputerResourceOverrides | null | undefined,
  right: ComputerResourceOverrides | null | undefined,
): boolean {
  return (
    (left?.cpuLimit ?? "") === (right?.cpuLimit ?? "") &&
    (left?.memoryLimit ?? "") === (right?.memoryLimit ?? "") &&
    (left?.computerImage ?? "") === (right?.computerImage ?? "")
  );
}

function formatLimitParts(values?: {
  cpuLimit?: string;
  memoryLimit?: string;
  computerImage?: string;
} | null): string[] {
  if (!values) return [];
  const parts: string[] = [];
  if (values.cpuLimit) parts.push(`${values.cpuLimit} vCPU`);
  if (values.memoryLimit) parts.push(values.memoryLimit);
  if (values.computerImage) parts.push(values.computerImage);
  return parts;
}

function machineOptionLabel(machine: ComputerMachineSummary): string {
  return machine.hostAddress ? `${machine.name} (${machine.hostAddress})` : machine.name;
}

export function BotMachineSettings({
  bot,
  computerHost,
  computerStatus,
  vpnConfigured = false,
  disabled = false,
  pickerRef,
  onChanged,
}: {
  bot: Bot;
  computerHost?: ComputerStatus["host"];
  computerStatus?: ComputerStatus;
  vpnConfigured?: boolean;
  disabled?: boolean;
  pickerRef?: RefObject<HTMLDivElement | null>;
  onChanged?: () => void;
}) {
  const { t } = useLingui();
  const ids = useId();
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();

  const listQuery = useQuery(queries.computerMachines.list.queryOptions());
  const data = listQuery.data;

  const [drawer, setDrawer] = useState<DrawerState | null>(null);
  const [editDetail, setEditDetail] = useState<ComputerMachineDetail | null>(null);
  const [editLoadError, setEditLoadError] = useState<string | null>(null);
  const [editLoading, setEditLoading] = useState(false);

  const [pendingSwitch, setPendingSwitch] = useState<PendingSwitch | null>(null);
  const [switching, setSwitching] = useState(false);
  const [switchMode, setSwitchMode] = useState<"switch_now" | "next_start" | "fallback" | null>(
    null,
  );
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [inlineError, setInlineError] = useState<string | null>(null);

  const savedMachineId = bot.computerMachineId ?? null;
  const savedOverrides = bot.computerOverrides ?? null;
  const [overrideDraft, setOverrideDraft] = useState(() => overridesDraftFrom(savedOverrides));

  useEffect(() => {
    setOverrideDraft(overridesDraftFrom(savedOverrides));
  }, [
    bot.id,
    savedOverrides?.cpuLimit,
    savedOverrides?.memoryLimit,
    savedOverrides?.computerImage,
  ]);

  useEffect(() => {
    if (drawer?.kind !== "edit") {
      setEditDetail(null);
      setEditLoadError(null);
      setEditLoading(false);
      return;
    }
    let cancelled = false;
    setEditLoading(true);
    setEditLoadError(null);
    setEditDetail(null);
    rpc.computerMachines
      .get({ id: drawer.machine.id })
      .then((detail) => {
        if (!cancelled) setEditDetail(detail);
      })
      .catch((caught) => {
        if (!cancelled) setEditLoadError(errorText(caught, t`Could not load machine`));
      })
      .finally(() => {
        if (!cancelled) setEditLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [drawer, t]);

  const orderedProviders = useMemo(() => (data ? sortProviders(data.providers) : []), [data]);

  if (!data || (data.machines.length === 0 && !data.canManage)) return null;

  const defaultMachine =
    data.machines.find((machine) => machine.id === data.defaultMachineId) ??
    data.machines.find((machine) => machine.isDefault) ??
    data.machines[0];
  const assignedMachine = savedMachineId
    ? data.machines.find((machine) => machine.id === savedMachineId)
    : undefined;
  const hostMatchedMachine = computerHost?.machineId
    ? data.machines.find((machine) => machine.id === computerHost.machineId)
    : undefined;
  const effectiveMachine = assignedMachine ?? hostMatchedMachine ?? defaultMachine;

  const selectValue = savedMachineId ?? DEFAULT_MACHINE_VALUE;
  const envPinned = savedMachineId === null && Boolean(computerHost?.envPinned);
  const canManage = data.canManage;
  const isTeamBot = bot.computerMode === "team";

  const machineNameFor = (machineId: string | null): string => {
    if (machineId === null) {
      return defaultMachine ? t`Default (${defaultMachine.name})` : t`Default`;
    }
    return data.machines.find((entry) => entry.id === machineId)?.name ?? machineId;
  };

  const currentSourceName =
    computerHost?.machineName ?? effectiveMachine?.name ?? t`current machine`;

  const invalidateAfterChange = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queries.computerMachines.list.key() }),
      queryClient.invalidateQueries({ queryKey: queries.computer.status.key() }),
    ]);
    onChanged?.();
  };

  const runSwitch = async (
    target: {
      machineId: string | null;
      overrides: ComputerResourceOverrides | null;
      promoteToDedicated: boolean;
    },
    mode: "switch_now" | "next_start",
    options?: { allowLastSavedFallback?: boolean; fromDialog?: boolean },
  ) => {
    setSwitching(true);
    setSwitchMode(options?.allowLastSavedFallback ? "fallback" : mode);
    setSwitchError(null);
    setInlineError(null);
    try {
      const result = await rpc.bots.switchComputerMachine({
        botId: bot.id,
        machineId: target.machineId,
        overrides: target.overrides,
        mode,
        ...(target.promoteToDedicated ? { enableDedicatedIfTeam: true } : {}),
        ...(options?.allowLastSavedFallback ? { allowLastSavedFallback: true } : {}),
      });

      if (result.status === "save_failed") {
        setPendingSwitch({
          targetMachineId: target.machineId,
          targetMachineName: machineNameFor(target.machineId),
          sourceMachineName: currentSourceName,
          overrides: target.overrides,
          promoteToDedicated: target.promoteToDedicated,
          saveFailed: {
            reason: result.reason,
            lastSavedAt: result.lastSavedAt,
            canFallbackToLastSaved: result.canFallbackToLastSaved,
          },
        });
        return;
      }

      setPendingSwitch(null);
      if (result.status === "saved") {
        toast.success(
          result.promotedToDedicated
            ? t`Enabled Own computer and switched machine`
            : t`Machine updated`,
        );
      } else if (result.status === "pending_restart") {
        toast.success(t`Saved for next start`);
      } else if (result.status === "switched") {
        toast.success(
          result.usedLastSavedFallback
            ? t`Switched machine using last saved /home backup`
            : t`Computer moved`,
        );
      }
      await invalidateAfterChange();
    } catch (caught) {
      const message = errorText(caught, t`Could not switch machine`);
      if (options?.fromDialog) {
        setSwitchError(message);
      } else {
        setInlineError(message);
      }
    } finally {
      setSwitching(false);
      setSwitchMode(null);
    }
  };

  const initiateSwitch = (
    targetMachineId: string | null,
    targetOverrides: ComputerResourceOverrides | null,
  ) => {
    setInlineError(null);
    setSwitchError(null);
    const promoteToDedicated = isTeamBot && targetMachineId !== null;
    if (
      needsSwitchConfirmation({
        isTeamBot,
        targetMachineId,
        computerStatus,
      })
    ) {
      setPendingSwitch({
        targetMachineId,
        targetMachineName: machineNameFor(targetMachineId),
        sourceMachineName: currentSourceName,
        overrides: targetOverrides,
        promoteToDedicated,
        saveFailed: null,
      });
      return;
    }
    void runSwitch(
      {
        machineId: targetMachineId,
        overrides: targetOverrides,
        promoteToDedicated,
      },
      "switch_now",
      { fromDialog: false },
    );
  };

  const handleSelectChange = (value: string) => {
    if (value === ADD_MACHINE_VALUE) {
      const defaultProvider = orderedProviders[0];
      if (!defaultProvider) return;
      setDrawer({ kind: "add", providerId: defaultProvider.id });
      return;
    }
    const nextMachineId = value === DEFAULT_MACHINE_VALUE ? null : value;
    if (nextMachineId === savedMachineId) return;
    const nextMachine =
      nextMachineId === null
        ? defaultMachine
        : data.machines.find((entry) => entry.id === nextMachineId);
    const sameProvider =
      Boolean(effectiveMachine && nextMachine) &&
      effectiveMachine?.providerKind === nextMachine?.providerKind;
    initiateSwitch(nextMachineId, sameProvider ? savedOverrides : null);
  };

  const handleCreateMachine = async (input: {
    name: string;
    providerKind: string;
    values: Record<string, string>;
    defaults: ComputerMachineDefaults;
  }) => {
    const created = await rpc.computerMachines.create({
      name: input.name,
      providerKind: input.providerKind,
      values: input.values,
      defaults: input.defaults,
    });
    await queryClient.invalidateQueries({ queryKey: queries.computerMachines.list.key() });
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queries.me.key() }),
      queryClient.invalidateQueries({ queryKey: queries.cloudAccounts.key() }),
    ]);
    setDrawer(null);
    toast.success(t`Machine added`);
    initiateSwitch(created.id, null);
  };

  const handleUpdateMachine = async (
    machineId: string,
    input: {
      name: string;
      providerKind: string;
      values: Record<string, string>;
      defaults: ComputerMachineDefaults;
    },
  ) => {
    await rpc.computerMachines.update({
      id: machineId,
      name: input.name,
      values: input.values,
      defaults: input.defaults,
    });
    await invalidateAfterChange();
    setDrawer(null);
    toast.success(t`Saved`);
  };

  const options = [
    {
      value: DEFAULT_MACHINE_VALUE,
      label: defaultMachine ? t`Default (${defaultMachine.name})` : t`Default`,
    },
    ...data.machines.map((machine) => ({
      value: machine.id,
      label: machineOptionLabel(machine),
    })),
    ...(canManage ? [{ value: ADD_MACHINE_VALUE, label: t`+ Add machine…` }] : []),
  ];

  const showVpnHint = Boolean(vpnConfigured && effectiveMachine && !effectiveMachine.supportsVpn);
  const showOverrides = Boolean(effectiveMachine?.supportsResourceOverrides);

  const customParts = formatLimitParts(savedOverrides);
  const inheritedParts = formatLimitParts(effectiveMachine?.defaults);
  const overridesSummary =
    customParts.length > 0
      ? t`Custom: ${customParts.join(", ")}`
      : inheritedParts.length > 0
        ? t`Inherited: ${inheritedParts.join(", ")}`
        : t`Inherited: Machine defaults`;

  const draftOverrides = normalizeOverridesDraft(overrideDraft);
  const hasOverrideChanges = !sameOverrides(draftOverrides, savedOverrides);
  const hasAnyOverrideInput =
    Boolean(overrideDraft.cpuLimit.trim()) ||
    Boolean(overrideDraft.memoryLimit.trim()) ||
    Boolean(overrideDraft.computerImage.trim()) ||
    Boolean(savedOverrides?.cpuLimit || savedOverrides?.memoryLimit || savedOverrides?.computerImage);

  const drawerProvider =
    drawer?.kind === "add"
      ? orderedProviders.find((entry) => entry.id === drawer.providerId) ?? orderedProviders[0]
      : drawer?.kind === "edit"
        ? data.providers.find((entry) => entry.id === drawer.machine.providerKind)
        : undefined;

  return (
    <div ref={pickerRef} className="space-y-2 py-1" data-testid="bot-machine-settings">
      <Field orientation="horizontal" className="min-h-10 justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <FieldLabel htmlFor={`${ids}-machine`} className="font-normal text-foreground">
            <Trans>Machine</Trans>
          </FieldLabel>
          {envPinned ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Badge
                    variant="outline"
                    className="cursor-help text-caption font-normal"
                    data-testid="bot-machine-env-pinned"
                  >
                    <Trans>Env pinned</Trans>
                  </Badge>
                }
              />
              <TooltipContent>
                <Trans>
                  Routed by SANDBOX_PROVIDER_OVERRIDES. Selecting a machine here overrides the .env
                  pin immediately.
                </Trans>
              </TooltipContent>
            </Tooltip>
          ) : null}
        </div>
        <div className="flex min-w-0 max-w-2/3 items-center gap-1">
          <OptionSelect
            id={`${ids}-machine`}
            data-testid="bot-machine-select"
            className="w-fit max-w-full"
            value={selectValue}
            disabled={disabled || switching}
            onValueChange={handleSelectChange}
            options={options}
          />
          {canManage && assignedMachine?.source === "ui" ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              data-testid="bot-machine-edit"
              aria-label={t`Edit machine`}
              title={t`Edit machine`}
              disabled={disabled || switching}
              onClick={() => setDrawer({ kind: "edit", machine: assignedMachine })}
            >
              <Pencil className="size-3.5" />
            </Button>
          ) : null}
        </div>
      </Field>

      {showVpnHint ? (
        <p data-testid="bot-machine-vpn-hint" className="text-caption text-muted-foreground">
          <Trans>
            VPN is Docker-only and won't apply on {effectiveMachine?.displayName ?? t`this host`}.
          </Trans>
        </p>
      ) : null}

      {inlineError ? <Notice tone="error">{inlineError}</Notice> : null}

      {drawer ? (
        <div
          data-testid="bot-machine-inline-drawer"
          className="space-y-3 rounded-lg border border-border bg-background p-3"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="text-body-sm font-medium text-foreground">
              {drawer.kind === "add" ? (
                <Trans>Add machine</Trans>
              ) : (
                <Trans>Edit {drawer.machine.name}</Trans>
              )}
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t`Close`}
              onClick={() => setDrawer(null)}
            >
              <X className="size-3.5" />
            </Button>
          </div>

          {drawer.kind === "add" && orderedProviders.length > 1 ? (
            <Field>
              <FieldLabel htmlFor={`${ids}-drawer-provider`}>
                <Trans>Provider</Trans>
              </FieldLabel>
              <OptionSelect
                id={`${ids}-drawer-provider`}
                value={drawerProvider?.id ?? null}
                onValueChange={(providerId) => setDrawer({ kind: "add", providerId })}
                options={orderedProviders.map((provider) => ({
                  value: provider.id,
                  label: provider.displayName,
                }))}
              />
            </Field>
          ) : null}

          {drawer.kind === "edit" && editLoading ? (
            <div className="flex items-center gap-2 py-2 text-body-sm text-muted-foreground">
              <Spinner />
              <Trans>Loading machine…</Trans>
            </div>
          ) : drawer.kind === "edit" && editLoadError ? (
            <Notice tone="error">{editLoadError}</Notice>
          ) : drawerProvider ? (
            <ComputerMachineForm
              compact
              provider={drawerProvider}
              machine={drawer.kind === "edit" ? editDetail ?? undefined : undefined}
              onCancel={() => setDrawer(null)}
              onSubmit={(payload) =>
                drawer.kind === "add"
                  ? handleCreateMachine(payload)
                  : handleUpdateMachine(drawer.machine.id, payload)
              }
            />
          ) : null}
        </div>
      ) : null}

      {showOverrides ? (
        <div className="pb-1" data-testid="bot-machine-overrides">
          <Disclosure
            summary={
              <span className="flex flex-wrap items-center gap-1.5 text-caption text-muted-foreground">
                <span className="font-medium text-foreground">
                  <Trans>Overrides</Trans>
                </span>
                <span className="rounded-md bg-muted px-1.5 py-0.5">{overridesSummary}</span>
              </span>
            }
            contentClassName="pt-3"
          >
            <div className="space-y-2.5 rounded-lg border border-border/70 bg-background/60 p-3">
              <Field>
                <FieldLabel htmlFor={`${ids}-override-cpu`} className="text-caption font-normal">
                  <Trans>CPU limit</Trans>
                </FieldLabel>
                <Input
                  id={`${ids}-override-cpu`}
                  type="text"
                  disabled={disabled || switching}
                  value={overrideDraft.cpuLimit}
                  placeholder={effectiveMachine?.defaults.cpuLimit ?? t`Machine default`}
                  onChange={(event) =>
                    setOverrideDraft((prev) => ({ ...prev, cpuLimit: event.target.value }))
                  }
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={`${ids}-override-memory`} className="text-caption font-normal">
                  <Trans>Memory limit</Trans>
                </FieldLabel>
                <Input
                  id={`${ids}-override-memory`}
                  type="text"
                  disabled={disabled || switching}
                  value={overrideDraft.memoryLimit}
                  placeholder={effectiveMachine?.defaults.memoryLimit ?? t`Machine default`}
                  onChange={(event) =>
                    setOverrideDraft((prev) => ({ ...prev, memoryLimit: event.target.value }))
                  }
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={`${ids}-override-image`} className="text-caption font-normal">
                  <Trans>Image</Trans>
                </FieldLabel>
                <Input
                  id={`${ids}-override-image`}
                  type="text"
                  spellCheck={false}
                  disabled={disabled || switching}
                  value={overrideDraft.computerImage}
                  placeholder={effectiveMachine?.defaults.computerImage ?? t`Machine default`}
                  onChange={(event) =>
                    setOverrideDraft((prev) => ({ ...prev, computerImage: event.target.value }))
                  }
                />
              </Field>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={disabled || switching || !hasAnyOverrideInput}
                  onClick={() =>
                    setOverrideDraft({ cpuLimit: "", memoryLimit: "", computerImage: "" })
                  }
                >
                  <Trans>Reset to machine defaults</Trans>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={disabled || switching || !hasOverrideChanges}
                  onClick={() => initiateSwitch(savedMachineId, draftOverrides)}
                >
                  {switching ? <Spinner /> : null}
                  <Trans>Apply overrides</Trans>
                </Button>
              </div>
            </div>
          </Disclosure>
        </div>
      ) : null}

      <BotMachineSwitchDialog
        open={pendingSwitch !== null}
        targetMachineName={pendingSwitch?.targetMachineName ?? ""}
        sourceMachineName={pendingSwitch?.sourceMachineName ?? ""}
        promoteToDedicated={pendingSwitch?.promoteToDedicated ?? false}
        busy={switching}
        busyMode={switchMode}
        error={switchError}
        saveFailed={pendingSwitch?.saveFailed ?? null}
        onCancel={() => {
          if (switching) return;
          setPendingSwitch(null);
          setSwitchError(null);
        }}
        onConfirm={(mode) => {
          if (!pendingSwitch) return;
          void runSwitch(
            {
              machineId: pendingSwitch.targetMachineId,
              overrides: pendingSwitch.overrides,
              promoteToDedicated: pendingSwitch.promoteToDedicated,
            },
            mode,
            { fromDialog: true },
          );
        }}
        onFallbackLastSaved={() => {
          if (!pendingSwitch) return;
          void runSwitch(
            {
              machineId: pendingSwitch.targetMachineId,
              overrides: pendingSwitch.overrides,
              promoteToDedicated: pendingSwitch.promoteToDedicated,
            },
            "switch_now",
            { allowLastSavedFallback: true, fromDialog: true },
          );
        }}
      />
    </div>
  );
}
