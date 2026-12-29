import { Trans, useLingui } from "@lingui/react/macro";
import type {
  ComputerMachineDefaults,
  ComputerMachineDetail,
  ComputerMachineTestInput,
  ComputerMachineTestResult,
  ComputerProviderDescriptor,
  ComputerProviderField,
} from "@rakazo/contracts";
import {
  Button,
  Disclosure,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FormActions,
  Input,
  OptionSelect,
  Spinner,
  SwitchField,
  Textarea,
  cn,
} from "@rakazo/ui-web";
import { Upload } from "lucide-react";
import type { DragEvent, FormEvent, ReactNode } from "react";
import { useEffect, useId, useRef, useState } from "react";
import { useSave } from "../../lib/query/query";
import { rpc } from "../../lib/query/rpc";
import { errorText } from "../../lib/query/user-error";
import { Notice } from "../Notice";

const MAX_PEM_FILE_BYTES = 64 * 1024;
const DEFAULT_FIELD_KEYS = new Set([
  "project",
  "computerImage",
  "cpuLimit",
  "memoryLimit",
  "processLimit",
]);

type ComputerMachineFormSubmit = {
  name: string;
  providerKind: string;
  values: Record<string, string>;
  defaults: ComputerMachineDefaults;
};

interface ComputerMachineFormProps {
  /** Provider descriptor describing fields and capabilities. */
  provider: ComputerProviderDescriptor;
  /** Existing machine detail when editing; omit when creating a new machine. */
  machine?: ComputerMachineDetail;
  /** Pre-filled name when creating a new machine. */
  defaultName?: string;
  /** Called with the validated draft on Save. */
  onSubmit: (input: ComputerMachineFormSubmit) => Promise<void> | void;
  /** Optional cancel/back handler. */
  onCancel?: () => void;
  /** Optional destructive control (e.g. Delete machine) rendered on the left of FormActions. */
  destructiveAction?: ReactNode;
  /** External pending state (e.g. parent mutation in flight). */
  pending?: boolean;
  /** Override the submit button label. */
  submitLabel?: string;
  /** Compact spacing for the Bot Side Panel inline admin drawer. */
  compact?: boolean;
  /** Override connection testing (defaults to `rpc.computerMachines.test`). */
  onTestConnection?: (input: ComputerMachineTestInput) => Promise<ComputerMachineTestResult>;
}

// Field labels arrive from the server in English; translate known registry keys.
function useFieldLabel() {
  const { t } = useLingui();
  const labels: Record<string, string> = {
    accessKeyId: t`Access key ID`,
    accessKeySecret: t`Access key secret`,
    apiKey: t`API key`,
    apiToken: t`API token`,
    apiUrl: t`API URL`,
    baseUrl: t`API URL`,
    clientCert: t`Client certificate`,
    clientKey: t`Client private key`,
    computerImage: t`Computer image`,
    cpuLimit: t`CPU limit`,
    desktopId: t`Desktop ID`,
    endUserId: t`End user ID`,
    environmentId: t`Environment ID`,
    mcpToken: t`Gateway token`,
    mcpUrl: t`Gateway URL`,
    memoryLimit: t`Memory limit`,
    org: t`Organization`,
    processLimit: t`Process limit`,
    project: t`Project`,
    region: t`Region`,
    regionId: t`Region`,
    rootfs: t`Root filesystem`,
    serverCert: t`Server certificate`,
    shape: t`Shape`,
    target: t`Target`,
    template: t`Template`,
  };
  return (field: { key: string; label: string }) => labels[field.key] ?? field.label;
}

function buildInitialValues(
  provider: ComputerProviderDescriptor,
  machine?: ComputerMachineDetail,
): Record<string, string> {
  const values: Record<string, string> = {};
  if (machine) {
    for (const [key, value] of Object.entries(machine.values)) {
      values[key] = value;
    }
    for (const key of DEFAULT_FIELD_KEYS) {
      const defaultValue = machine.defaults[key as keyof ComputerMachineDefaults];
      if (!values[key] && defaultValue) values[key] = defaultValue;
    }
  }
  for (const field of provider.fields) {
    if (values[field.key] !== undefined) continue;
    if (field.kind === "toggle") values[field.key] = field.default ?? "false";
    else if (field.kind === "select" && field.default !== undefined) values[field.key] = field.default;
  }
  return values;
}

function isFieldVisible(field: ComputerProviderField, values: Record<string, string>): boolean {
  if (!field.visibleWhen) return true;
  const current = values[field.visibleWhen.key] ?? "";
  return field.visibleWhen.equals !== undefined ? current === field.visibleWhen.equals : Boolean(current);
}

function isSecretSaved(
  field: ComputerProviderField,
  fields: readonly ComputerProviderField[],
  machine: ComputerMachineDetail | undefined,
  values: Record<string, string>,
): boolean {
  if (field.kind !== "secret" || !machine?.savedSecrets[field.key]) return false;
  const urlChanged = fields.some(
    (candidate) =>
      candidate.kind === "url" &&
      (values[candidate.key] ?? "") !== (machine.values[candidate.key] ?? ""),
  );
  if (urlChanged) return false;
  if (
    field.destination &&
    (values[field.destination] ?? "") !== (machine.values[field.destination] ?? "")
  ) {
    return false;
  }
  const scopeChanged = fields.some(
    (candidate) =>
      candidate.scopesSecrets &&
      (values[candidate.key] ?? "") !== (machine.values[candidate.key] ?? ""),
  );
  return !scopeChanged;
}

function collectRequestValues(
  provider: ComputerProviderDescriptor,
  values: Record<string, string>,
): { values: Record<string, string>; defaults: ComputerMachineDefaults } {
  const nextValues: Record<string, string> = {};
  const defaults: ComputerMachineDefaults = {};
  for (const field of provider.fields) {
    if (!isFieldVisible(field, values)) continue;
    const raw = values[field.key];
    if (raw === undefined) continue;
    const value = raw.trim();
    if (!value) continue;
    nextValues[field.key] = value;
    if (DEFAULT_FIELD_KEYS.has(field.key)) {
      defaults[field.key as keyof ComputerMachineDefaults] = value;
    }
  }
  return { values: nextValues, defaults };
}

async function readUtf8PemFile(file: File): Promise<string> {
  if (file.size > MAX_PEM_FILE_BYTES) {
    throw new Error("FILE_TOO_LARGE");
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.includes(0)) {
    throw new Error("INVALID_UTF8");
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("INVALID_UTF8");
  }
  const normalized = text.replace(/\r\n?/g, "\n");
  if (!normalized.trim()) {
    throw new Error("FILE_EMPTY");
  }
  return normalized;
}

export function ComputerMachineForm({
  provider,
  machine,
  defaultName = "",
  onSubmit,
  onCancel,
  destructiveAction,
  pending = false,
  submitLabel,
  compact = false,
  onTestConnection,
}: ComputerMachineFormProps) {
  const { t } = useLingui();
  const fieldLabel = useFieldLabel();
  const nameId = useId();
  const selectIdPrefix = useId();
  const [name, setName] = useState(machine?.name ?? defaultName);
  const [values, setValues] = useState<Record<string, string>>(() =>
    buildInitialValues(provider, machine),
  );
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ComputerMachineTestResult | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(`${provider.id}:${machine?.id ?? "new"}`);

  const save = useSave<ComputerMachineFormSubmit, void>({
    sensitive: true,
    save: async (payload) => {
      await onSubmit(payload);
    },
  });

  const targetKey = `${provider.id}:${machine?.id ?? "new"}`;
  useEffect(() => {
    if (resetKey === targetKey) return;
    setResetKey(targetKey);
    setName(machine?.name ?? defaultName);
    setValues(buildInitialValues(provider, machine));
    setTestResult(null);
    setTestError(null);
    setNameError(null);
    save.reset();
  }, [defaultName, machine, provider, resetKey, save, targetKey]);

  const busy = pending || save.pending;
  const setField = (key: string, value: string) => {
    setValues((prev) => ({ ...prev, [key]: value }));
    setTestResult(null);
    setTestError(null);
    setNameError(null);
    if (save.error) save.reset();
  };

  const visibleFields = provider.fields.filter((field) => isFieldVisible(field, values));
  const primaryFields = visibleFields.filter(
    (field) => !field.advanced && !DEFAULT_FIELD_KEYS.has(field.key),
  );
  const defaultFields = visibleFields.filter(
    (field) => !field.advanced && DEFAULT_FIELD_KEYS.has(field.key),
  );
  const advancedFields = visibleFields.filter((field) => field.advanced);

  const handleTest = async () => {
    if (busy || testing) return;
    setTesting(true);
    setTestResult(null);
    setTestError(null);
    const { values: requestValues } = collectRequestValues(provider, values);
    const testFn = onTestConnection ?? ((input) => rpc.computerMachines.test(input));
    try {
      const result = await testFn({
        providerKind: provider.id,
        values: requestValues,
        ...(machine ? { machineId: machine.id } : {}),
      });
      setTestResult(result);
    } catch (caught) {
      setTestError(errorText(caught, t`Connection test failed`));
    } finally {
      setTesting(false);
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const trimmedName = name.trim();
    if (!trimmedName) {
      setNameError(t`Enter a machine name.`);
      return;
    }
    const { values: nextValues, defaults } = collectRequestValues(provider, values);
    setNameError(null);
    save.run({
      name: trimmedName,
      providerKind: provider.id,
      values: nextValues,
      defaults,
    });
  };

  const renderField = (field: ComputerProviderField) => {
    const saved = isSecretSaved(field, provider.fields, machine, values);
    const label = fieldLabel(field);
    const required = field.required && !saved;
    const value = values[field.key] ?? "";
    const placeholder = saved ? t`Saved: leave blank to keep` : field.placeholder;

    if (field.format === "pem") {
      return (
        <PemField
          key={field.key}
          label={label}
          value={value}
          required={required}
          placeholder={placeholder}
          description={field.description}
          compact={compact}
          disabled={busy}
          onChange={(next) => setField(field.key, next)}
        />
      );
    }

    if (field.kind === "select") {
      const id = `${selectIdPrefix}-${field.key}`;
      return (
        <Field key={field.key}>
          <FieldLabel htmlFor={id}>{label}</FieldLabel>
          <OptionSelect
            id={id}
            value={value || (field.required ? null : "")}
            onValueChange={(next) => setField(field.key, next)}
            required={field.required}
            disabled={busy}
            className="w-fit max-w-full"
            options={[
              ...(field.required ? [] : [{ value: "", label: t`Default` }]),
              ...(field.options ?? []),
            ]}
          />
          {field.description ? <FieldDescription>{field.description}</FieldDescription> : null}
        </Field>
      );
    }

    if (field.kind === "toggle") {
      return (
        <SwitchField
          key={field.key}
          label={label}
          description={field.description}
          checked={value === "true"}
          disabled={busy}
          onCheckedChange={(checked) => setField(field.key, checked ? "true" : "false")}
        />
      );
    }

    const inputType = field.kind === "secret" ? "password" : field.kind === "url" ? "url" : "text";
    return (
      <TextInputField
        key={field.key}
        label={label}
        value={value}
        type={inputType}
        required={required}
        secret={field.kind === "secret"}
        placeholder={placeholder}
        description={field.description}
        minLength={field.minLength}
        maxLength={field.maxLength}
        onChange={(next) => setField(field.key, next)}
      />
    );
  };

  const renderTestStatus = () => {
    if (testError) {
      return <Notice tone="error">{testError}</Notice>;
    }
    if (!testResult) return null;
    if (!testResult.ok) {
      return <Notice tone="error">{testResult.message || t`Connection test failed`}</Notice>;
    }
    return (
      <Notice tone="success">
        <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="font-medium">
            <Trans>Connected</Trans>
          </span>
          <span className="text-muted-foreground">{t`${testResult.latencyMs} ms`}</span>
          {testResult.details?.project ? (
            <span className="text-muted-foreground">
              {t`project ${testResult.details.project}`}
            </span>
          ) : null}
          {testResult.details?.instanceCount !== undefined ? (
            <span className="text-muted-foreground">
              {testResult.details.instanceCount === 1
                ? t`1 instance`
                : t`${testResult.details.instanceCount} instances`}
            </span>
          ) : null}
        </span>
      </Notice>
    );
  };

  return (
    <form
      className={cn("grid", compact ? "gap-3" : "gap-4")}
      data-testid="computer-machine-form"
      onSubmit={handleSubmit}
    >
      <fieldset className="contents" disabled={busy}>
        <Field>
          <FieldLabel htmlFor={nameId}>
            <Trans>Name</Trans>
          </FieldLabel>
          <Input
            id={nameId}
            type="text"
            required
            maxLength={64}
            value={name}
            placeholder={t`${provider.displayName} machine`}
            onChange={(event) => {
              setName(event.target.value);
              setNameError(null);
              if (save.error) save.reset();
            }}
          />
        </Field>

        {primaryFields.map(renderField)}

        {defaultFields.length > 0 ? (
          <div className={cn("grid gap-3 pt-1", !compact && "border-t border-border pt-4")}>
            <div className="text-label font-medium text-muted-foreground">
              <Trans>Resource defaults</Trans>
            </div>
            <div className={cn("grid gap-3", !compact && "sm:grid-cols-2")}>
              {defaultFields.map(renderField)}
            </div>
          </div>
        ) : null}

        {advancedFields.length > 0 ? (
          <Disclosure
            summary={
              <span className="text-body-sm text-muted-foreground">
                <Trans>Advanced</Trans>
              </span>
            }
            contentClassName="pt-3"
          >
            <div className="grid gap-3">{advancedFields.map(renderField)}</div>
          </Disclosure>
        ) : null}
      </fieldset>

      {nameError ? (
        <Notice tone="error">{nameError}</Notice>
      ) : save.error ? (
        <Notice tone="error">{errorText(save.error, t`Could not save machine`)}</Notice>
      ) : null}
      {renderTestStatus()}

      <FormActions destructive={destructiveAction}>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={busy || testing}
          onClick={() => void handleTest()}
        >
          {testing ? <Spinner /> : null}
          <Trans>Test connection</Trans>
        </Button>
        {onCancel ? (
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onCancel}>
            <Trans>Cancel</Trans>
          </Button>
        ) : null}
        <Button type="submit" size="sm" disabled={busy}>
          {save.pending ? <Spinner /> : null}
          {submitLabel ?? (machine ? t`Save` : t`Save machine`)}
        </Button>
      </FormActions>
    </form>
  );
}

function TextInputField({
  label,
  value,
  onChange,
  type,
  required,
  secret,
  placeholder,
  description,
  minLength,
  maxLength,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type: "text" | "url" | "password";
  required?: boolean;
  secret?: boolean;
  placeholder?: string;
  description?: string;
  minLength?: number;
  maxLength?: number;
}) {
  const id = useId();
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        type={type}
        autoComplete={secret ? "off" : undefined}
        spellCheck={false}
        value={value}
        placeholder={placeholder}
        required={required}
        minLength={minLength}
        maxLength={maxLength}
        onChange={(event) => onChange(event.target.value)}
      />
      {description ? <FieldDescription>{description}</FieldDescription> : null}
    </Field>
  );
}

function PemField({
  label,
  value,
  onChange,
  required,
  placeholder,
  description,
  compact,
  disabled,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
  placeholder?: string;
  description?: string;
  compact?: boolean;
  disabled?: boolean;
}) {
  const { t } = useLingui();
  const id = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef(0);
  const [dragging, setDragging] = useState(false);
  const [loadedFileName, setLoadedFileName] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);

  const loadFile = async (file: File) => {
    setFileError(null);
    try {
      const content = await readUtf8PemFile(file);
      setLoadedFileName(file.name);
      onChange(content);
    } catch (error) {
      setLoadedFileName(null);
      if (error instanceof Error && error.message === "FILE_TOO_LARGE") {
        setFileError(t`File must be 64 KB or smaller.`);
      } else if (error instanceof Error && error.message === "FILE_EMPTY") {
        setFileError(t`File is empty.`);
      } else {
        setFileError(t`File must be valid UTF-8 text.`);
      }
    }
  };

  const handleDragEnter = (event: DragEvent<HTMLDivElement>) => {
    if (disabled) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setDragging(true);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (disabled) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    if (!dragging) setDragging(true);
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragging(false);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepthRef.current = 0;
    setDragging(false);
    if (disabled) return;
    const file = event.dataTransfer.files?.[0];
    if (file) void loadFile(file);
  };

  return (
    <Field>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        <input
          ref={fileInputRef}
          type="file"
          accept=".crt,.pem,.key,.cer,text/plain"
          hidden
          aria-hidden="true"
          tabIndex={-1}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void loadFile(file);
          }}
        />
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={disabled}
          onClick={() => fileInputRef.current?.click()}
        >
          <Upload data-icon="inline-start" />
          <Trans>Upload file</Trans>
        </Button>
      </div>
      <div
        data-dragging={dragging || undefined}
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={cn(
          "rounded-lg transition-colors",
          dragging && "bg-muted/50 ring-2 ring-ring/60",
        )}
      >
        <Textarea
          id={id}
          rows={compact ? 3 : 4}
          className="font-mono text-body-sm"
          spellCheck={false}
          autoComplete="off"
          value={value}
          required={required}
          placeholder={placeholder}
          aria-invalid={Boolean(fileError) || undefined}
          onChange={(event) => {
            setLoadedFileName(null);
            setFileError(null);
            onChange(event.target.value);
          }}
        />
      </div>
      {loadedFileName ? (
        <p className="text-caption text-muted-foreground">
          <Trans>Loaded {loadedFileName}</Trans>
        </p>
      ) : null}
      {fileError ? <FieldError>{fileError}</FieldError> : null}
      {description ? <FieldDescription>{description}</FieldDescription> : null}
    </Field>
  );
}
