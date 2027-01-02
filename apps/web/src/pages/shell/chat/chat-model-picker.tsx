import { Trans, useLingui } from "@lingui/react/macro";
import { useListSearch } from "@rakazo/chat-ui/hooks";
import type { ChatModelChoice, ConnectableCliProvider, ModelMark } from "@rakazo/core";
import {
  collapseOlderModels,
  connectableCliChoices,
  connectableCliProviderId,
  groupModelChoices,
  modelChoiceSearchText,
  modelMark,
} from "@rakazo/core";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandList,
  ListSearchInput,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@rakazo/ui-web";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  GripVerticalIcon,
  PlusIcon,
  RotateCcwIcon,
} from "lucide-react";
import type { KeyboardEvent, ReactNode } from "react";
import { useId, useMemo, useRef, useState } from "react";
import { ModelMarkIcon } from "../../../components/models/ModelMarkIcon";
import { TextOnlyMark } from "../../../components/models/TextOnlyMark";
import type { ModelDropEdge } from "../../../lib/models/model-order-preference";
import {
  applyModelOrder,
  modelOrderPreference,
  reorderModelKeys,
} from "../../../lib/models/model-order-preference";

/**
 * A bot's model as one settings row, or as a small button in the message box (`compact`): either
 * names the model in use and opens the list.
 */
export function ChatModelPicker({
  id,
  choices,
  value,
  onChange,
  compact = false,
  selectedLabel,
  mark,
  detail,
  aside,
  staysOpen,
  onConnect,
  connectProviders,
  onConnectProvider,
  disabled,
  open: openProp,
  onOpenChange,
  hint,
  keyShortcuts,
}: {
  id?: string;
  choices: readonly ChatModelChoice[];
  value: string;
  onChange: (key: string) => void;
  compact?: boolean;
  /** What the button calls the selected choice, when that differs from its row in the list. */
  selectedLabel?: string;
  /** The selected model's maker, marked on the compact button. */
  mark?: ModelMark;
  /** Shown after the model on the compact button, such as its thinking level. */
  detail?: string;
  /** More of the model's settings beside the list (`compact` only); `close` shuts the panel. */
  aside?: (close: () => void) => ReactNode;
  /** Whether picking this model leaves the panel open, so its other settings can be changed next. */
  staysOpen?: (key: string) => boolean;
  /** Offered at the end of the list, to connect a provider's models. */
  onConnect?: () => void;
  /** Unconnected local CLI providers the server offers, listed to jump straight to their setup. */
  connectProviders?: readonly ConnectableCliProvider[];
  onConnectProvider?: (provider: string) => void;
  disabled?: boolean;
  /** Controls whether the list is open, for a caller that also opens it from the keyboard. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Shown on hover over the compact button, such as its keyboard shortcuts. */
  hint?: ReactNode;
  /** The compact button's shortcuts, in `aria-keyshortcuts` form. */
  keyShortcuts?: string;
}) {
  const { t } = useLingui();
  const imagesHintId = useId();
  const [openState, setOpen] = useState(false);
  const open = openProp ?? openState;
  const connectChoices = useMemo(() => connectableCliChoices(connectProviders), [connectProviders]);
  const rows = useMemo(
    () => [
      ...choices.map((choice) => ({ choice, connect: false as const })),
      ...connectChoices.map((choice) => ({ choice, connect: true as const })),
    ],
    [choices, connectChoices],
  );
  const { query, setQuery, showSearch, visible } = useListSearch(rows, {
    text: (row) => modelChoiceSearchText(row.choice),
  });
  const modelOrder = modelOrderPreference.use();
  const isSearching = query.trim().length > 0;
  // Older versions of each model wait behind Show more, one provider at a time.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const sections = useMemo(() => {
    const grouped = groupModelChoices(
      visible.flatMap((row) => (row.connect ? [] : [row.choice])),
      "",
    ).map((section) =>
      section.heading ? { ...section, data: applyModelOrder(section.data, modelOrder) } : section,
    );
    return collapseOlderModels(grouped, value, expanded);
  }, [visible, value, expanded, modelOrder]);
  const visibleConnectProviders = useMemo(
    () => visible.flatMap((row) => (row.connect ? [row.choice] : [])),
    [visible],
  );
  const selected = choices.find((choice) => choice.key === value);
  const textOnly = selected?.images === false;
  const model = selectedLabel ?? selected?.label ?? t`Choose a model`;

  type DragItem = { key: string; sectionKey: string };
  type DropTarget = { key: string; sectionKey: string; edge: ModelDropEdge };
  const [drag, setDrag] = useState<DragItem | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  const dragRef = useRef<DragItem | null>(null);
  const suppressSelectKeyRef = useRef<string | null>(null);

  function clearDrag() {
    dragRef.current = null;
    setDrag(null);
    setDropTarget(null);
  }

  function commitReorder(
    sectionChoices: readonly ChatModelChoice[],
    draggedKey: string,
    targetKey: string,
    edge: ModelDropEdge,
  ) {
    const sectionKeys = sectionChoices.map((item) => item.key).filter(Boolean);
    const next = reorderModelKeys(
      sectionKeys,
      modelOrderPreference.get(),
      draggedKey,
      targetKey,
      edge,
    );
    modelOrderPreference.set(next);
  }

  function handleCommandKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (disabled || isSearching || !event.altKey) return;
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    const activeItem = event.currentTarget.querySelector<HTMLElement>(
      '[data-slot="command-item"][data-selected="true"][data-model-key]',
    );
    const activeKey = activeItem?.getAttribute("data-model-key");
    if (!activeKey) return;
    const section = sections.find(
      (entry) => entry.heading && entry.data.some((item) => item.key === activeKey),
    );
    if (!section || section.data.length <= 1) return;
    const index = section.data.findIndex((item) => item.key === activeKey);
    const neighbor = section.data[index + (event.key === "ArrowUp" ? -1 : 1)];
    if (!neighbor?.key) return;
    event.preventDefault();
    event.stopPropagation();
    commitReorder(
      section.data,
      activeKey,
      neighbor.key,
      event.key === "ArrowUp" ? "before" : "after",
    );
  }

  // A list closed by its owner (a keyboard shortcut) starts unfiltered next time too.
  if (!open && query) setQuery("");
  if (!open && expanded.size) setExpanded(new Set());
  if (!open && (drag || dropTarget)) clearDrag();
  const hasCustomOrder = modelOrder.length > 0 && !isSearching;

  function openChange(next: boolean) {
    setOpen(next);
    onOpenChange?.(next);
  }
  const sidePanel = compact && open ? aside?.(() => openChange(false)) : null;
  const compactTrigger = (
    <PopoverTrigger
      id={id}
      disabled={disabled}
      aria-label={detail ? t`Model: ${model}, ${detail}` : t`Model: ${model}`}
      aria-describedby={textOnly ? imagesHintId : undefined}
      aria-keyshortcuts={keyShortcuts}
      className="flex h-8 min-w-0 max-w-64 items-center gap-1.5 rounded-full px-2.5 text-body-sm text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40"
    >
      <ModelMarkIcon mark={mark} className="size-3.5 shrink-0 text-foreground" />
      <span className="min-w-0 truncate text-foreground">{model}</span>
      {detail ? <span className="shrink-0 whitespace-nowrap">{detail}</span> : null}
      {textOnly ? <TextOnlyMark /> : null}
      <ChevronDownIcon className="size-3.5 shrink-0" aria-hidden="true" />
    </PopoverTrigger>
  );

  return (
    <Popover open={open} onOpenChange={openChange}>
      <span id={imagesHintId} hidden>{t`Can't read images`}</span>
      {compact ? (
        hint ? (
          // The tooltip stays mounted so the button keeps its focus, and hides while the list is open.
          <Tooltip>
            <TooltipTrigger render={compactTrigger} />
            {open ? null : <TooltipContent>{hint}</TooltipContent>}
          </Tooltip>
        ) : (
          compactTrigger
        )
      ) : (
        <PopoverTrigger
          id={id}
          disabled={disabled}
          aria-describedby={textOnly ? imagesHintId : undefined}
          className="flex min-h-12 w-full items-center justify-between gap-3 text-start text-body text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="shrink-0 whitespace-nowrap">
            <Trans>Model</Trans>
          </span>
          <span className="flex min-w-0 items-center gap-2 text-muted-foreground">
            <span className="min-w-0 wrap-anywhere">{model}</span>
            {textOnly ? <TextOnlyMark /> : null}
            <ChevronRightIcon className="size-4 shrink-0 rtl:rotate-180" aria-hidden="true" />
          </span>
        </PopoverTrigger>
      )}
      {open ? (
        <PopoverContent
          align={compact ? "end" : "start"}
          side={compact ? "top" : "bottom"}
          collisionAvoidance={{ side: "flip", align: "shift", fallbackAxisSide: "none" }}
          className={`${
            !compact
              ? "w-(--anchor-width)"
              : sidePanel
                ? "w-[min(40rem,calc(100vw-2rem))] flex-col sm:flex-row"
                : "w-80"
          } max-h-(--available-height) gap-0 overflow-hidden bg-popover p-0 opacity-100 animate-none! backdrop-filter-none`}
        >
          <Command
            shouldFilter={false}
            onKeyDown={handleCommandKeyDown}
            className={`h-auto min-h-0 max-h-(--available-height) rounded-none bg-popover *:data-[slot=command-input-wrapper]:shrink-0 ${sidePanel ? "sm:flex-1" : ""}`}
          >
            {showSearch ? (
              <ListSearchInput
                command
                query={query}
                setQuery={setQuery}
                label={t`Search models`}
                placeholder={t`Search`}
              />
            ) : null}
            <CommandList
              className={`min-h-0 flex-1 overflow-y-auto ${compact ? "max-h-[min(28rem,60vh)]" : "max-h-80"}`}
            >
              <CommandEmpty>
                <Trans>No matching models</Trans>
              </CommandEmpty>
              {sections.map((section) => {
                const canReorderSection =
                  Boolean(section.heading) && !disabled && !isSearching && section.data.length > 1;
                return (
                  <CommandGroup
                    key={section.key}
                    heading={
                      section.heading ? (
                        <span className="flex items-center gap-1.5">
                          {sectionMark(section.data) ? (
                            <ModelMarkIcon mark={sectionMark(section.data)} className="size-3" />
                          ) : null}
                          {section.heading}
                        </span>
                      ) : undefined
                    }
                  >
                    {section.data.map((choice) => {
                      const canDrag = canReorderSection && Boolean(choice.key);
                      const choiceMark = modelMark(choice);
                      const isDragging =
                        drag?.sectionKey === section.key && drag.key === choice.key;
                      const activeDropEdge =
                        dropTarget?.sectionKey === section.key && dropTarget.key === choice.key
                          ? dropTarget.edge
                          : null;
                      return (
                        <CommandItem
                          key={choice.key}
                          aria-label={choice.label}
                          value={choice.key}
                          data-model-key={canDrag ? choice.key : undefined}
                          data-drop-edge={activeDropEdge ?? undefined}
                          data-checked={choice.key === value}
                          aria-describedby={choice.images === false ? imagesHintId : undefined}
                          aria-keyshortcuts={canDrag ? "Alt+ArrowUp Alt+ArrowDown" : undefined}
                          draggable={canDrag}
                          className={`${isDragging ? "opacity-50" : ""} ${
                            activeDropEdge === "before"
                              ? "before:absolute before:inset-x-2 before:top-0 before:h-0.5 before:rounded-full before:bg-primary"
                              : activeDropEdge === "after"
                                ? "after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full after:bg-primary"
                                : ""
                          }`}
                          onPointerDown={() => {
                            suppressSelectKeyRef.current = null;
                          }}
                          onDragStart={(event) => {
                            if (!canDrag) return;
                            event.stopPropagation();
                            const item = { key: choice.key, sectionKey: section.key };
                            dragRef.current = item;
                            suppressSelectKeyRef.current = choice.key;
                            setDrag(item);
                            setDropTarget(null);
                            if (event.dataTransfer) {
                              event.dataTransfer.effectAllowed = "move";
                              event.dataTransfer.setData("text/plain", choice.key);
                            }
                          }}
                          onDragOver={(event) => {
                            const active = dragRef.current;
                            if (
                              !canDrag ||
                              !active ||
                              active.sectionKey !== section.key ||
                              active.key === choice.key
                            ) {
                              return;
                            }
                            event.preventDefault();
                            event.stopPropagation();
                            if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
                            const box = event.currentTarget.getBoundingClientRect();
                            const edge: ModelDropEdge =
                              event.clientY > box.top + box.height / 2 ? "after" : "before";
                            if (
                              dropTarget?.key !== choice.key ||
                              dropTarget.sectionKey !== section.key ||
                              dropTarget.edge !== edge
                            ) {
                              setDropTarget({ key: choice.key, sectionKey: section.key, edge });
                            }
                          }}
                          onDragLeave={(event) => {
                            if (
                              dropTarget?.key === choice.key &&
                              dropTarget.sectionKey === section.key &&
                              !event.currentTarget.contains(event.relatedTarget as Node | null)
                            ) {
                              setDropTarget(null);
                            }
                          }}
                          onDrop={(event) => {
                            const active = dragRef.current;
                            if (
                              !canDrag ||
                              !active ||
                              active.sectionKey !== section.key ||
                              active.key === choice.key
                            ) {
                              return;
                            }
                            event.preventDefault();
                            event.stopPropagation();
                            const box = event.currentTarget.getBoundingClientRect();
                            const edge: ModelDropEdge =
                              dropTarget?.key === choice.key &&
                              dropTarget.sectionKey === section.key &&
                              event.clientY === 0
                                ? dropTarget.edge
                                : event.clientY > box.top + box.height / 2
                                  ? "after"
                                  : "before";
                            commitReorder(section.data, active.key, choice.key, edge);
                            clearDrag();
                          }}
                          onDragEnd={() => {
                            clearDrag();
                          }}
                          onSelect={() => {
                            if (dragRef.current) return;
                            if (suppressSelectKeyRef.current === choice.key) {
                              suppressSelectKeyRef.current = null;
                              return;
                            }
                            onChange(choice.key);
                            if (!staysOpen?.(choice.key)) openChange(false);
                          }}
                        >
                          {canDrag ? (
                            <GripVerticalIcon
                              aria-hidden="true"
                              className="size-3.5 shrink-0 cursor-grab text-muted-foreground/40 transition-opacity group-hover/command-item:text-muted-foreground group-data-selected/command-item:text-muted-foreground active:cursor-grabbing"
                            />
                          ) : null}
                          <ModelMarkIcon
                            mark={choiceMark}
                            className={`size-3.5 shrink-0 ${choiceMark ? "text-foreground" : "text-muted-foreground"}`}
                          />
                          <span className="min-w-0 flex-1 wrap-anywhere">
                            {choice.title ?? choice.label}
                          </span>
                          {choice.images === false ? (
                            <span className="shrink-0 text-muted-foreground">
                              <TextOnlyMark />
                            </span>
                          ) : null}
                        </CommandItem>
                      );
                    })}
                    {section.collapsed ? (
                      <CommandItem
                        value={`more:${section.key}`}
                        className="text-muted-foreground"
                        onSelect={() => setExpanded(new Set(expanded).add(section.key))}
                      >
                        {t`Show more`}
                      </CommandItem>
                    ) : null}
                  </CommandGroup>
                );
              })}
              {visibleConnectProviders.length && onConnectProvider ? (
                <CommandGroup>
                  {visibleConnectProviders.map((item) => {
                    const provider = connectableCliProviderId(item) ?? "";
                    const itemMark = modelMark({ provider, modelLabel: item.label });
                    return (
                      <CommandItem
                        key={item.key}
                        value={item.key}
                        aria-label={`${item.label}, ${t`Connect`}`}
                        onSelect={() => {
                          openChange(false);
                          if (provider) onConnectProvider(provider);
                        }}
                      >
                        {itemMark ? (
                          <ModelMarkIcon mark={itemMark} className="size-3.5 shrink-0" />
                        ) : (
                          <PlusIcon aria-hidden="true" className="size-4 shrink-0" />
                        )}
                        <span className="min-w-0 flex-1 truncate">{item.label}</span>
                        <span className="shrink-0 text-body-xs text-muted-foreground">
                          <Trans>Connect</Trans>
                        </span>
                      </CommandItem>
                    );
                  })}
                </CommandGroup>
              ) : null}
              {onConnect ? (
                <CommandGroup>
                  <CommandItem
                    value="connect-a-model"
                    onSelect={() => {
                      openChange(false);
                      onConnect();
                    }}
                  >
                    <PlusIcon aria-hidden="true" className="size-4" />
                    {t`Connect a model`}
                  </CommandItem>
                </CommandGroup>
              ) : null}
            </CommandList>
            {hasCustomOrder ? (
              <div className="flex shrink-0 items-center justify-end border-t border-border px-2 py-1">
                <button
                  type="button"
                  onClick={() => modelOrderPreference.set([])}
                  className="flex items-center gap-1.5 rounded-sm px-2 py-1 text-body-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <RotateCcwIcon className="size-3 shrink-0" aria-hidden="true" />
                  <Trans>Reset to defaults</Trans>
                </button>
              </div>
            ) : null}
          </Command>
          {sidePanel ? (
            <div className="shrink-0 border-t border-border sm:w-52 sm:border-s sm:border-t-0">
              {sidePanel}
            </div>
          ) : null}
        </PopoverContent>
      ) : null}
    </Popover>
  );
}

/** A provider section's maker, when its models share one. */
function sectionMark(models: readonly ChatModelChoice[]) {
  const first = models[0] ? modelMark(models[0]) : undefined;
  return first && models.every((model) => modelMark(model) === first) ? first : undefined;
}
