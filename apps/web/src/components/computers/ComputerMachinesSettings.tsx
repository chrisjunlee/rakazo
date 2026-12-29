import { Trans, useLingui } from "@lingui/react/macro";
import { useListSearch } from "@rakazo/chat-ui/hooks";
import type {
  ComputerMachineDefaults,
  ComputerMachineDetail,
  ComputerMachineListResult,
  ComputerMachineSummary,
  ComputerProviderDescriptor,
} from "@rakazo/contracts";
import { COMPUTER_MACHINE_IN_USE_ERROR } from "@rakazo/contracts";
import {
  Badge,
  Button,
  Command,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandList,
  Field,
  FieldLabel,
  ListSearchInput,
  OptionSelect,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Spinner,
  toast,
} from "@rakazo/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Box, Cloud, Plus, Server, Trash2 } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { rpc } from "../../lib/query/rpc";
import { errorText } from "../../lib/query/user-error";
import { ConfirmDialog } from "../ConfirmDialog";
import { Notice } from "../Notice";
import { SettingsPageHeader } from "../settings/SettingsPageHeader";
import { SettingsGroup, SettingsListRow, SettingsRow } from "../settings/SettingsRows";
import { ComputerMachineForm } from "./ComputerMachineForm";

type MachineSubpage =
  | { kind: "add"; provider: ComputerProviderDescriptor }
  | { kind: "edit"; machine: ComputerMachineSummary };

type AssignedBot = { id: string; name: string };

function readInUseBots(error: unknown): AssignedBot[] | null {
  if (!error || typeof error !== "object") return null;
  const data = "data" in error ? (error as { data?: unknown }).data : undefined;
  if (!data || typeof data !== "object") return null;
  const record = data as { code?: unknown; bots?: unknown };
  if (record.code !== COMPUTER_MACHINE_IN_USE_ERROR || !Array.isArray(record.bots)) return null;
  return record.bots.filter(
    (entry): entry is AssignedBot =>
      Boolean(entry) &&
      typeof entry === "object" &&
      typeof (entry as { id?: unknown }).id === "string" &&
      typeof (entry as { name?: unknown }).name === "string",
  );
}

function isSelfHostedProvider(provider: ComputerProviderDescriptor): boolean {
  return Boolean(
    provider.capabilities.allowPrivateUrls || provider.fields.some((field) => field.format === "pem"),
  );
}

function sortProviders(
  providers: readonly ComputerProviderDescriptor[],
): ComputerProviderDescriptor[] {
  return [...providers].sort((left, right) => {
    const leftSelfHosted = isSelfHostedProvider(left);
    const rightSelfHosted = isSelfHostedProvider(right);
    if (leftSelfHosted && !rightSelfHosted) return -1;
    if (rightSelfHosted && !leftSelfHosted) return 1;
    return left.displayName.localeCompare(right.displayName);
  });
}

function ProviderIcon({
  locality,
  selfHosted = false,
}: {
  locality: "local" | "remote";
  selfHosted?: boolean;
}) {
  if (locality === "local") {
    return <Box className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden />;
  }
  if (selfHosted) {
    return (
      <Server className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden />
    );
  }
  return <Cloud className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden />;
}

export function ComputerMachinesSettings({
  onSubpageChange,
}: {
  /** Notifies the parent Settings overlay when a machine add/edit sub-page replaces the list. */
  onSubpageChange?: (active: boolean) => void;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  const defaultSelectId = useId();
  const pageRef = useRef<HTMLDivElement>(null);
  const [subpage, setSubpage] = useState<MachineSubpage | null>(null);

  const listQuery = useQuery(queries.computerMachines.list.queryOptions());
  const data = listQuery.data;

  const setOpenSubpage = (next: MachineSubpage | null) => {
    setSubpage(next);
    onSubpageChange?.(next !== null);
  };

  useEffect(() => {
    if (subpage) pageRef.current?.scrollIntoView?.({ block: "start" });
  }, [subpage]);

  const setDefault = useSave({
    save: (machineId: string, client) => client.computerMachines.setDefault({ machineId }),
    stale: [queries.me.key(), queries.cloudAccounts.key()],
    onSaved: (next: ComputerMachineListResult) => {
      queryClient.setQueryData(queries.computerMachines.list.queryKey(), next);
      toast.success(t`Default machine updated`);
    },
    failed: t`Could not update default machine`,
  });

  const orderedProviders = useMemo(
    () => (data ? sortProviders(data.providers) : []),
    [data],
  );

  const machineMeta = (machine: ComputerMachineSummary) => {
    const parts: string[] = [];
    parts.push(
      machine.source === "env" && machine.locality === "local" ? t`Built-in` : machine.displayName,
    );
    if (machine.locality === "local") parts.push(t`Local`);
    else if (machine.hostAddress) parts.push(machine.hostAddress);
    if (machine.assignedBotCount > 0 || machine.source === "ui") {
      parts.push(
        machine.assignedBotCount === 1
          ? t`1 bot`
          : t`${machine.assignedBotCount} bots`,
      );
    }
    return (
      <span className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-body-sm text-muted-foreground">
        {parts.map((part, index) => (
          <span key={index} className="truncate">
            {part}
          </span>
        ))}
      </span>
    );
  };

  if (subpage && data) {
    if (subpage.kind === "add") {
      return (
        <div ref={pageRef} data-testid="computer-machine-page">
          <div className="mb-6">
            <SettingsPageHeader
              title={t`Add ${subpage.provider.displayName}`}
              onBack={() => setOpenSubpage(null)}
            />
          </div>
          <ComputerMachineForm
            provider={subpage.provider}
            onCancel={() => setOpenSubpage(null)}
            onSubmit={async ({ name, providerKind, values, defaults }) => {
              await rpc.computerMachines.create({ name, providerKind, values, defaults });
              await Promise.all([
                queryClient.invalidateQueries({ queryKey: queries.computerMachines.list.key() }),
                queryClient.invalidateQueries({ queryKey: queries.me.key() }),
                queryClient.invalidateQueries({ queryKey: queries.cloudAccounts.key() }),
              ]);
              toast.success(t`Machine added`);
              setOpenSubpage(null);
            }}
          />
        </div>
      );
    }

    const provider = data.providers.find((entry) => entry.id === subpage.machine.providerKind);
    return (
      <div ref={pageRef} data-testid="computer-machine-page">
        <EditMachinePage
          summary={subpage.machine}
          provider={provider}
          allMachines={data.machines}
          onBack={() => setOpenSubpage(null)}
          onSaved={async () => {
            await Promise.all([
              queryClient.invalidateQueries({ queryKey: queries.computerMachines.list.key() }),
              queryClient.invalidateQueries({ queryKey: queries.me.key() }),
              queryClient.invalidateQueries({ queryKey: queries.cloudAccounts.key() }),
            ]);
            toast.success(t`Saved`);
            setOpenSubpage(null);
          }}
          onDeleted={async (next) => {
            queryClient.setQueryData(queries.computerMachines.list.queryKey(), next);
            await Promise.all([
              queryClient.invalidateQueries({ queryKey: queries.me.key() }),
              queryClient.invalidateQueries({ queryKey: queries.cloudAccounts.key() }),
            ]);
            toast.success(t`Machine deleted`);
            setOpenSubpage(null);
          }}
        />
      </div>
    );
  }

  if (listQuery.isLoadingError) {
    return (
      <SettingsGroup title={<Trans>Machines & providers</Trans>} data-testid="computer-machines">
        <div className="p-4">
          <Notice tone="error">
            {errorText(listQuery.error, t`Could not load computer machines`)}
          </Notice>
        </div>
      </SettingsGroup>
    );
  }

  if (!data) return null;

  const envMachines = data.machines.filter((machine) => machine.source === "env");
  const uiMachines = [...data.machines.filter((machine) => machine.source === "ui")].sort(
    (left, right) => left.name.localeCompare(right.name),
  );
  const defaultMachine =
    data.machines.find((machine) => machine.id === data.defaultMachineId) ??
    data.machines.find((machine) => machine.isDefault);

  return (
    <div className="space-y-4">
      <SettingsGroup
        as="ul"
        title={<Trans>Machines & providers</Trans>}
        data-testid="computer-machines"
      >
        {envMachines.map((machine) => (
          <li
            key={machine.id}
            data-testid={`computer-machine-${machine.id}`}
            data-provider-kind={machine.providerKind}
            data-source={machine.source}
            className="flex min-h-[52px] items-center gap-2.5 px-3 py-2"
          >
            <ProviderIcon
              locality={machine.locality}
              selfHosted={machine.supportsResourceOverrides}
            />
            <div className="min-w-0 flex-1">
              <div className="truncate text-body-lg text-foreground">{machine.name}</div>
              {machineMeta(machine)}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <Badge variant="outline">
                <Trans>Env</Trans>
              </Badge>
              {machine.isDefault ? (
                <Badge variant="secondary">
                  <Trans>Default</Trans>
                </Badge>
              ) : null}
            </div>
          </li>
        ))}
        {uiMachines.map((machine) => (
          <li
            key={machine.id}
            data-testid={`computer-machine-${machine.id}`}
            data-provider-kind={machine.providerKind}
            data-source={machine.source}
          >
            {data.canManage ? (
              <SettingsListRow
                onClick={() => setOpenSubpage({ kind: "edit", machine })}
                leading={
                  <ProviderIcon
                    locality={machine.locality}
                    selfHosted={machine.supportsResourceOverrides}
                  />
                }
                label={
                  <span className="block min-w-0">
                    <span className="block truncate text-body-lg text-foreground">
                      {machine.name}
                    </span>
                    {machineMeta(machine)}
                  </span>
                }
              >
                {machine.isDefault ? (
                  <Badge variant="secondary">
                    <Trans>Default</Trans>
                  </Badge>
                ) : null}
              </SettingsListRow>
            ) : (
              <div className="flex min-h-[52px] items-center gap-2.5 px-3 py-2">
                <ProviderIcon
                  locality={machine.locality}
                  selfHosted={machine.supportsResourceOverrides}
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-body-lg text-foreground">{machine.name}</div>
                  {machineMeta(machine)}
                </div>
                {machine.isDefault ? (
                  <Badge variant="secondary">
                    <Trans>Default</Trans>
                  </Badge>
                ) : null}
              </div>
            )}
          </li>
        ))}
        {data.canManage && orderedProviders.length > 0 ? (
          <li>
            <AddMachinePopover
              providers={orderedProviders}
              onPick={(provider) => setOpenSubpage({ kind: "add", provider })}
            />
          </li>
        ) : null}
      </SettingsGroup>

      {data.machines.length > 0 ? (
        <SettingsGroup>
          <SettingsRow
            label={
              <span id={defaultSelectId}>
                <Trans>Default for new bots</Trans>
              </span>
            }
            control={
              data.canManage ? (
                <OptionSelect
                  aria-labelledby={defaultSelectId}
                  data-testid="default-computer-machine"
                  className="w-56 max-w-full"
                  disabled={setDefault.pending}
                  value={data.defaultMachineId}
                  onValueChange={(machineId) => {
                    if (machineId !== data.defaultMachineId) setDefault.run(machineId);
                  }}
                  options={data.machines.map((machine) => ({
                    value: machine.id,
                    label: machine.name,
                  }))}
                />
              ) : (
                <span className="text-body-sm text-muted-foreground">
                  {defaultMachine?.name ?? data.defaultMachineId}
                </span>
              )
            }
          />
        </SettingsGroup>
      ) : null}
    </div>
  );
}

function AddMachinePopover({
  providers,
  onPick,
}: {
  providers: ComputerProviderDescriptor[];
  onPick: (provider: ComputerProviderDescriptor) => void;
}) {
  const { t } = useLingui();
  const searchRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const {
    query,
    setQuery,
    visible: matching,
  } = useListSearch(providers, {
    text: (provider) => `${provider.displayName} ${provider.id}`,
    threshold: 0,
  });

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setQuery("");
        setOpen(next);
      }}
    >
      <PopoverTrigger
        render={
          <button
            type="button"
            data-testid="add-computer-machine"
            className="flex w-full items-center gap-2 rounded-b-xl px-3 py-3 text-start text-body text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <Plus className="size-4" aria-hidden />
            <Trans>Add machine / provider</Trans>
          </button>
        }
      />
      <PopoverContent
        align="start"
        sideOffset={6}
        initialFocus={searchRef}
        className="w-[min(360px,var(--available-width))] gap-0 overflow-hidden p-0 motion-reduce:animate-none"
      >
        <Command label={t`Add machine / provider`} shouldFilter={false} loop>
          <ListSearchInput
            command
            inputRef={searchRef}
            query={query}
            setQuery={setQuery}
            label={t`Add machine / provider`}
            placeholder={t`Search`}
          />
          <CommandList className="rk-scroll max-h-80">
            <CommandEmpty>
              <Trans>No results</Trans>
            </CommandEmpty>
            <CommandGroup>
              {matching.map((provider) => (
                <CommandItem
                  key={provider.id}
                  value={provider.id}
                  onSelect={() => {
                    setOpen(false);
                    onPick(provider);
                  }}
                >
                  <ProviderIcon
                    locality="remote"
                    selfHosted={isSelfHostedProvider(provider)}
                  />
                  <span className="min-w-0 truncate">{provider.displayName}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

function EditMachinePage({
  summary,
  provider,
  allMachines,
  onBack,
  onSaved,
  onDeleted,
}: {
  summary: ComputerMachineSummary;
  provider?: ComputerProviderDescriptor;
  allMachines: ComputerMachineSummary[];
  onBack: () => void;
  onSaved: () => Promise<void>;
  onDeleted: (next: ComputerMachineListResult) => Promise<void>;
}) {
  const { t } = useLingui();
  const [detail, setDetail] = useState<ComputerMachineDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [reassignTo, setReassignTo] = useState<string | null>(null);
  const [inUseBots, setInUseBots] = useState<AssignedBot[] | null>(null);
  const reassignLabelId = useId();

  useEffect(() => {
    let alive = true;
    setDetail(null);
    setLoadError(null);
    rpc.computerMachines
      .get({ id: summary.id })
      .then((loaded) => {
        if (alive) setDetail(loaded);
      })
      .catch((caught: unknown) => {
        if (alive) setLoadError(errorText(caught, t`Could not load machine`));
      });
    return () => {
      alive = false;
    };
  }, [summary.id, t]);

  const reassignTargets = allMachines.filter((machine) => machine.id !== summary.id);
  const activeAssignedCount = inUseBots ? inUseBots.length : (detail?.assignedBotCount ?? summary.assignedBotCount);
  const needsReassignment = activeAssignedCount > 0;

  const openDelete = () => {
    setDeleteError(null);
    setReassignTo(null);
    setInUseBots(null);
    setDeleteOpen(true);
  };

  const confirmDelete = async () => {
    if (deleting) return;
    if (needsReassignment && !reassignTo) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const next = await rpc.computerMachines.delete({
        id: summary.id,
        ...(needsReassignment && reassignTo ? { reassignToMachineId: reassignTo } : {}),
      });
      setDeleteOpen(false);
      await onDeleted(next);
    } catch (caught) {
      const bots = readInUseBots(caught);
      if (bots) {
        setInUseBots(bots);
        setDeleteError(
          t`This machine is assigned to active bots. Choose another machine to reassign them before deleting.`,
        );
      } else {
        setDeleteError(errorText(caught, t`Could not delete machine`));
      }
    } finally {
      setDeleting(false);
    }
  };

  const handleUpdate = async (input: {
    name: string;
    providerKind: string;
    values: Record<string, string>;
    defaults: ComputerMachineDefaults;
  }) => {
    await rpc.computerMachines.update({
      id: summary.id,
      name: input.name,
      values: input.values,
      defaults: input.defaults,
    });
    await onSaved();
  };

  return (
    <div>
      <div className="mb-6">
        <SettingsPageHeader
          title={detail?.name ?? summary.name}
          subtitle={summary.displayName}
          onBack={onBack}
        />
      </div>

      {loadError ? (
        <Notice tone="error">{loadError}</Notice>
      ) : !detail || !provider ? (
        <div className="flex items-center gap-2 py-4 text-body-sm text-muted-foreground">
          <Spinner />
          <Trans>Loading machine…</Trans>
        </div>
      ) : (
        <ComputerMachineForm
          provider={provider}
          machine={detail}
          onCancel={onBack}
          onSubmit={handleUpdate}
          destructiveAction={
            <Button
              type="button"
              size="sm"
              variant="destructive-secondary"
              data-testid="delete-computer-machine"
              disabled={deleting}
              onClick={openDelete}
            >
              <Trash2 data-icon="inline-start" />
              <Trans>Delete machine</Trans>
            </Button>
          }
        />
      )}

      {deleteOpen ? (
        <ConfirmDialog
          open
          onCancel={() => {
            if (!deleting) setDeleteOpen(false);
          }}
          title={t`Delete ${detail?.name ?? summary.name}?`}
          description={
            needsReassignment
              ? activeAssignedCount === 1
                ? t`1 bot is currently assigned to this machine. Reassign it to another machine before deleting.`
                : t`${activeAssignedCount} bots are currently assigned to this machine. Reassign them to another machine before deleting.`
              : t`This removes the machine configuration and encrypted credentials from this server.`
          }
          confirmLabel={
            needsReassignment ? <Trans>Reassign & delete</Trans> : <Trans>Delete machine</Trans>
          }
          onConfirm={() => void confirmDelete()}
          busy={deleting}
          confirmDisabled={needsReassignment && (!reassignTo || reassignTargets.length === 0)}
          error={deleteError}
        >
          {needsReassignment ? (
            <div className="space-y-3 py-1">
              {inUseBots && inUseBots.length > 0 ? (
                <p className="text-body-sm text-muted-foreground">
                  <Trans>Assigned bots: {inUseBots.map((bot) => bot.name).join(", ")}</Trans>
                </p>
              ) : null}
              {reassignTargets.length > 0 ? (
                <Field>
                  <FieldLabel id={reassignLabelId}>
                    <Trans>Reassign bots to</Trans>
                  </FieldLabel>
                  <OptionSelect
                    aria-labelledby={reassignLabelId}
                    data-testid="delete-machine-reassign"
                    value={reassignTo}
                    onValueChange={setReassignTo}
                    placeholder={t`Choose a machine`}
                    options={reassignTargets.map((machine) => ({
                      value: machine.id,
                      label: machine.name,
                    }))}
                    disabled={deleting}
                  />
                </Field>
              ) : (
                <Notice tone="error">
                  <Trans>Add another machine before deleting this one.</Trans>
                </Notice>
              )}
            </div>
          ) : null}
        </ConfirmDialog>
      ) : null}
    </div>
  );
}
