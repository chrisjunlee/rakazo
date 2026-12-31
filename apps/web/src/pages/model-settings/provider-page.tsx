import { Trans, useLingui } from "@lingui/react/macro";
import { useListSearch } from "@rakazo/chat-ui/hooks";
import type { ConnectionModel } from "@rakazo/core";
import { ListSearchInput, SectionHeading } from "@rakazo/ui-web";
import { GripVerticalIcon, RotateCcwIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useMemo } from "react";
import { SettingsPageHeader } from "../../components/settings/SettingsPageHeader";
import { SettingsGroup, SettingsListRow } from "../../components/settings/SettingsRows";
import {
  applyModelOrder,
  modelOrderPreference,
  useModelReorder,
} from "../../lib/models/model-order-preference";

type ProviderModel = ConnectionModel;

/** One connection: its own settings, then the models that have settings of their own. */
export function ProviderPage({
  title,
  connection,
  footer,
  models,
  modelKey,
  onBack,
  onOpenModel,
}: {
  title: string;
  /** The connection's sign-in or key controls. */
  connection: ReactNode;
  /** Rename and disconnect, after everything else. */
  footer: ReactNode;
  models: ProviderModel[];
  /** Returns the `rakazo.modelOrder` key matching `ChatModelPicker` for a model id. */
  modelKey?: (modelId: string) => string;
  onBack: () => void;
  onOpenModel: (modelId: string) => void;
}) {
  const { t } = useLingui();
  const modelOrder = modelOrderPreference.use();
  const resolveKey = (id: string) => (modelKey ? modelKey(id) : id);
  const orderedModels = useMemo(
    () =>
      applyModelOrder(
        models.map((model) => ({ model, key: modelKey ? modelKey(model.id) : model.id })),
        modelOrder,
      ).map((entry) => entry.model),
    [models, modelKey, modelOrder],
  );
  const {
    query,
    setQuery,
    showSearch,
    visible: matching,
  } = useListSearch(orderedModels, {
    text: (model) => `${model.label} ${model.id}`,
    id: (model) => model.id,
  });
  const isSearching = query.trim().length > 0;
  const orderedKeys = useMemo(
    () => orderedModels.map((model) => (modelKey ? modelKey(model.id) : model.id)),
    [orderedModels, modelKey],
  );
  const reorder = useModelReorder({
    orderedKeys,
    enabled: !isSearching && matching.length > 1,
  });
  const savedKeySet = useMemo(() => new Set(modelOrder), [modelOrder]);
  const hasCustomOrder = !isSearching && orderedKeys.some((key) => savedKeySet.has(key));
  return (
    <div data-testid="model-provider-page">
      <div className="mb-6">
        <SettingsPageHeader title={title} onBack={onBack} />
      </div>
      {connection}
      {models.length ? (
        <section className="mt-8" data-testid="model-provider-models">
          <div className="mb-2.5 flex items-center justify-between gap-3">
            <SectionHeading variant="heading">
              <Trans>Models</Trans>
            </SectionHeading>
            {hasCustomOrder ? (
              <button
                type="button"
                onClick={() => modelOrderPreference.set([])}
                className="flex items-center gap-1.5 rounded-sm px-2 py-1 text-body-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <RotateCcwIcon className="size-3 shrink-0" aria-hidden="true" />
                <Trans>Reset to defaults</Trans>
              </button>
            ) : null}
          </div>
          {showSearch ? (
            <div className="mb-2.5">
              <ListSearchInput
                query={query}
                setQuery={setQuery}
                label={t`Search models`}
                placeholder={t`Search`}
              />
            </div>
          ) : null}
          <SettingsGroup as="ul">
            {matching.map((model) => {
              const row = reorder.getRow(resolveKey(model.id));
              return (
                <li
                  key={model.id}
                  {...row.props}
                  className={`group/model-row relative first:rounded-t-xl last:rounded-b-xl ${
                    row.isDragging ? "opacity-50" : ""
                  } ${
                    row.activeDropEdge === "before"
                      ? "before:pointer-events-none before:absolute before:inset-x-2 before:top-0 before:z-10 before:h-0.5 before:rounded-full before:bg-primary"
                      : row.activeDropEdge === "after"
                        ? "after:pointer-events-none after:absolute after:inset-x-2 after:bottom-0 after:z-10 after:h-0.5 after:rounded-full after:bg-primary"
                        : ""
                  }`}
                >
                  <SettingsListRow
                    aria-keyshortcuts={row.canDrag ? "Alt+ArrowUp Alt+ArrowDown" : undefined}
                    onClick={() => {
                      if (reorder.isDragActive()) return;
                      onOpenModel(model.id);
                    }}
                    leading={
                      row.canDrag ? (
                        <GripVerticalIcon
                          aria-hidden="true"
                          className="size-3.5 shrink-0 cursor-grab text-muted-foreground/40 transition-opacity group-hover/model-row:text-muted-foreground group-focus-within/model-row:text-muted-foreground active:cursor-grabbing"
                        />
                      ) : undefined
                    }
                    label={model.label}
                    className="rounded-none first:rounded-none group-first/model-row:rounded-t-xl group-last/model-row:rounded-b-xl"
                  />
                </li>
              );
            })}
            {matching.length ? null : (
              <li className="px-3 py-3 text-body text-muted-foreground">
                <Trans>No matching models</Trans>
              </li>
            )}
          </SettingsGroup>
        </section>
      ) : null}
      {footer}
    </div>
  );
}
