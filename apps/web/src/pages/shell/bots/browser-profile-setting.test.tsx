// @vitest-environment jsdom

import { flush } from "@rakazo/core/test-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  clearSharedBrowserSessions: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("../../../lib/query/rpc", () => {
  const client = {
    computer: {
      clearSharedBrowserSessions: mocks.clearSharedBrowserSessions,
    },
  };
  return {
    rpc: client,
    rpcForSpace: () => client,
    createSpaceRpc: () => client,
    selectedSpaceId: () => null,
  };
});

vi.mock("../../../components/ConfirmDialog", () => ({
  ConfirmDialog: ({
    open,
    title,
    confirmLabel,
    onConfirm,
    onCancel,
  }: {
    open: boolean;
    title: ReactNode;
    confirmLabel: ReactNode;
    onConfirm: () => void;
    onCancel: () => void;
  }) =>
    open ? (
      <div role="dialog">
        <span>{title}</span>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" data-confirm="true" onClick={onConfirm}>
          {confirmLabel}
        </button>
      </div>
    ) : null,
}));

vi.mock("@rakazo/ui-web", () => ({
  Button: ({
    variant: _variant,
    size: _size,
    ...props
  }: ComponentProps<"button"> & { variant?: string; size?: string }) => (
    <button type="button" {...props} />
  ),
  Field: ({
    orientation: _orientation,
    ...props
  }: ComponentProps<"div"> & { orientation?: string }) => <div {...props} />,
  FieldLabel: ({ htmlFor, children, ...props }: ComponentProps<"label">) => (
    <label htmlFor={htmlFor} {...props}>
      {children}
    </label>
  ),
  Switch: ({
    checked,
    disabled,
    onCheckedChange,
    id,
  }: {
    checked: boolean;
    disabled?: boolean;
    onCheckedChange: (checked: boolean) => void;
    id?: string;
  }) => (
    <input
      id={id}
      type="checkbox"
      checked={checked}
      disabled={disabled}
      onChange={(event) => onCheckedChange(event.target.checked)}
    />
  ),
  toast: {
    success: mocks.toastSuccess,
    error: mocks.toastError,
  },
}));

import { BrowserProfileSetting } from "./browser-profile-setting";

let queryClient: QueryClient;
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  mocks.clearSharedBrowserSessions.mockReset();
  mocks.toastSuccess.mockReset();
  mocks.toastError.mockReset();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  queryClient.clear();
  vi.unstubAllGlobals();
});

async function renderSetting(props: Partial<ComponentProps<typeof BrowserProfileSetting>> = {}) {
  const onChange = props.onChange ?? vi.fn();
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <BrowserProfileSetting
          id="bot-1"
          botId="bot-1"
          mode="shared"
          disabled={false}
          canEdit={true}
          onChange={onChange}
          {...props}
        />
      </QueryClientProvider>,
    ),
  );
  await act(flush);
  return { onChange };
}

it("toggles between shared and isolated browser profile modes", async () => {
  const { onChange } = await renderSetting({ mode: "shared" });
  const toggle = container.querySelector<HTMLInputElement>("#bot-1-isolated-browser");
  expect(toggle?.checked).toBe(false);

  await act(async () => {
    toggle?.click();
  });
  expect(onChange).toHaveBeenCalledWith("isolated");

  await renderSetting({ mode: "isolated", onChange });
  expect(container.querySelector<HTMLInputElement>("#bot-1-isolated-browser")?.checked).toBe(true);
});

it("hides the clear sessions action when viewer cannot edit", async () => {
  await renderSetting({ canEdit: false });
  expect(container.textContent).not.toContain("Clear sessions");
});

it("confirms and clears shared browser sessions with success toast", async () => {
  mocks.clearSharedBrowserSessions.mockResolvedValue({ ok: true, cleared: true });
  await renderSetting();

  const trigger = [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Clear sessions"),
  );
  expect(trigger).toBeTruthy();
  await act(async () => trigger?.click());

  const confirm = container.querySelector<HTMLButtonElement>("button[data-confirm='true']");
  expect(confirm).toBeTruthy();
  await act(async () => confirm?.click());
  await act(flush);

  expect(mocks.clearSharedBrowserSessions).toHaveBeenCalledWith({ botId: "bot-1" });
  expect(mocks.toastSuccess).toHaveBeenCalledWith("Shared browser sessions cleared");
  expect(container.querySelector("[role='dialog']")).toBeNull();
});

it("shows error toast when clearing shared browser sessions fails", async () => {
  mocks.clearSharedBrowserSessions.mockRejectedValue(new Error("Browser is still running"));
  await renderSetting();

  const trigger = [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Clear sessions"),
  );
  await act(async () => trigger?.click());
  const confirm = container.querySelector<HTMLButtonElement>("button[data-confirm='true']");
  await act(async () => confirm?.click());
  await act(flush);

  expect(mocks.toastError).toHaveBeenCalledWith("Browser is still running");
  expect(mocks.toastSuccess).not.toHaveBeenCalled();
});
