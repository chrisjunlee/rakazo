// @vitest-environment jsdom
import type {
  ComputerMachineDetail,
  ComputerProviderDescriptor,
} from "@rakazo/contracts";
import { deferred } from "@rakazo/core/test-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ComputerMachineForm } from "./ComputerMachineForm";

const { testMachine } = vi.hoisted(() => ({
  testMachine: vi.fn(),
}));

vi.mock("../../lib/query/rpc", () => ({
  rpc: {
    get computerMachines() {
      return { test: testMachine };
    },
  },
  rpcForSpace: () => ({}),
  createSpaceRpc: () => ({}),
  selectedSpaceId: () => null,
}));

function renderWithQuery(node: ReactNode) {
  return (
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {node}
    </QueryClientProvider>
  );
}

const incusProvider: ComputerProviderDescriptor = {
  id: "incus",
  displayName: "Incus",
  capabilities: { perAccount: false, signIn: false, allowPrivateUrls: true },
  fields: [
    {
      key: "url",
      label: "Incus API URL",
      kind: "url",
      required: true,
      placeholder: "https://100.71.218.115:8443",
    },
    {
      key: "clientCert",
      label: "Client certificate",
      kind: "secret",
      format: "pem",
      destination: "url",
      required: true,
    },
    {
      key: "clientKey",
      label: "Client private key",
      kind: "secret",
      format: "pem",
      destination: "url",
      required: true,
    },
    {
      key: "serverCert",
      label: "Server certificate",
      kind: "secret",
      format: "pem",
      destination: "url",
      required: false,
      description: "Optional self-signed Incus server certificate to pin for TLS.",
    },
    {
      key: "project",
      label: "Project",
      kind: "text",
      default: "default",
      placeholder: "default",
      required: false,
    },
    {
      key: "computerImage",
      label: "Computer image",
      kind: "text",
      placeholder: "ghcr.io/elie222/rakazo/computer:edge",
      required: false,
    },
    {
      key: "cpuLimit",
      label: "CPU limit",
      kind: "text",
      default: "2",
      placeholder: "2",
      required: false,
    },
    {
      key: "memoryLimit",
      label: "Memory limit",
      kind: "text",
      default: "2GiB",
      placeholder: "2GiB",
      required: false,
    },
    {
      key: "processLimit",
      label: "Process limit",
      kind: "text",
      default: "2048",
      placeholder: "2048",
      required: false,
    },
  ],
};

const cloudProvider: ComputerProviderDescriptor = {
  id: "railway",
  displayName: "Railway",
  capabilities: { perAccount: false, signIn: false },
  fields: [
    { key: "apiToken", label: "API token", kind: "secret", required: true },
    {
      key: "region",
      label: "Region",
      kind: "select",
      required: false,
      options: [
        { value: "us-west", label: "US West" },
        { value: "eu-west", label: "EU West" },
      ],
    },
    { key: "isolated", label: "Isolated network", kind: "toggle", required: false },
    {
      key: "customEndpoint",
      label: "Custom endpoint",
      kind: "url",
      required: false,
      visibleWhen: { key: "isolated", equals: "true" },
    },
    {
      key: "environmentId",
      label: "Environment ID",
      kind: "text",
      required: false,
      advanced: true,
    },
  ],
};

const existingIncus: ComputerMachineDetail = {
  id: "machine-1",
  name: "M4 LAN Incus",
  providerKind: "incus",
  displayName: "Incus",
  source: "ui",
  locality: "remote",
  hostAddress: "192.168.1.50",
  isDefault: false,
  assignedBotCount: 2,
  defaults: {
    project: "rakazo",
    cpuLimit: "4",
    memoryLimit: "4GiB",
  },
  supportsResourceOverrides: true,
  supportsVpn: false,
  values: {
    url: "https://192.168.1.50:8443",
    project: "rakazo",
    cpuLimit: "4",
    memoryLimit: "4GiB",
  },
  savedSecrets: {
    clientCert: true,
    clientKey: true,
    serverCert: false,
  },
};

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

function fieldByLabel<T extends HTMLElement = HTMLInputElement>(label: string): T {
  const matched = [...host.querySelectorAll("label")].find((node) => node.textContent === label);
  if (!matched?.htmlFor) throw new Error(`No field labelled ${label}`);
  const el = document.getElementById(matched.htmlFor) as T | null;
  if (!el) throw new Error(`No control for ${label}`);
  return el;
}

function setControlValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

function buttonByText(label: string): HTMLButtonElement {
  const btn = [...host.querySelectorAll("button")].find((node) =>
    node.textContent?.includes(label),
  );
  if (!btn) throw new Error(`No button containing ${label}`);
  return btn;
}

function makeFile(content: string | Uint8Array<ArrayBuffer>, name: string, type = "text/plain"): File {
  return new File([content], name, { type });
}

function fileInputFor(label: string): HTMLInputElement {
  const textarea = fieldByLabel<HTMLTextAreaElement>(label);
  const group = textarea.closest('[data-slot="field"]');
  const input = group?.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error(`No file input for ${label}`);
  return input;
}

it("renders Name and dynamic fields for Incus including PEM textareas and Resource defaults", async () => {
  await act(async () =>
    root.render(renderWithQuery(<ComputerMachineForm provider={incusProvider} onSubmit={vi.fn()} />)),
  );

  expect(fieldByLabel("Name")).not.toBeNull();
  expect(fieldByLabel("Incus API URL").type).toBe("url");
  expect(fieldByLabel<HTMLTextAreaElement>("Client certificate").tagName).toBe("TEXTAREA");
  expect(fieldByLabel<HTMLTextAreaElement>("Client private key").tagName).toBe("TEXTAREA");
  expect(fieldByLabel<HTMLTextAreaElement>("Server certificate").tagName).toBe("TEXTAREA");
  expect(fileInputFor("Client certificate").accept).toContain(".crt");
  expect(fileInputFor("Client private key").accept).toContain(".key");
  expect(host.textContent).toContain("Resource defaults");
  expect(fieldByLabel("Project")).not.toBeNull();
  expect(fieldByLabel("CPU limit")).not.toBeNull();
  expect(fieldByLabel("Memory limit")).not.toBeNull();
  expect(fieldByLabel("Process limit")).not.toBeNull();
  expect(fieldByLabel("Computer image")).not.toBeNull();
});

it("renders dynamic cloud provider fields including select, toggle, visibleWhen, and advanced", async () => {
  const onSubmit = vi.fn();
  await act(async () =>
    root.render(renderWithQuery(<ComputerMachineForm provider={cloudProvider} onSubmit={onSubmit} />)),
  );

  expect(fieldByLabel("API token").type).toBe("password");
  expect(host.querySelector('[role="combobox"]')).not.toBeNull();
  expect(host.textContent).not.toContain("Custom endpoint");
  expect(host.textContent).toContain("Advanced");

  const toggle = host.querySelector<HTMLButtonElement>('[role="switch"]');
  await act(async () => toggle?.click());
  expect(fieldByLabel("Custom endpoint").type).toBe("url");
});

it("uploads UTF-8 PEM file via file picker and normalizes CRLF line endings", async () => {
  await act(async () =>
    root.render(renderWithQuery(<ComputerMachineForm provider={incusProvider} onSubmit={vi.fn()} />)),
  );

  const input = fileInputFor("Client certificate");
  const file = makeFile("-----BEGIN CERTIFICATE-----\r\nabc\r\n-----END CERTIFICATE-----\r\n", "client.crt");
  Object.defineProperty(input, "files", { value: [file], configurable: true });

  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await Promise.resolve();
  });

  await vi.waitFor(() => {
    expect(fieldByLabel<HTMLTextAreaElement>("Client certificate").value).toBe(
      "-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----\n",
    );
  });
  expect(host.textContent).toContain("Loaded client.crt");
});

it("reads dropped UTF-8 PEM file into draft state via drag-and-drop", async () => {
  await act(async () =>
    root.render(renderWithQuery(<ComputerMachineForm provider={incusProvider} onSubmit={vi.fn()} />)),
  );

  const textarea = fieldByLabel<HTMLTextAreaElement>("Client private key");
  const dropZone = textarea.parentElement;
  if (!dropZone) throw new Error("Missing drop zone");

  const file = makeFile("-----BEGIN PRIVATE KEY-----\nxyz\n-----END PRIVATE KEY-----\n", "client.key");
  const dragEnter = new Event("dragenter", { bubbles: true, cancelable: true });
  await act(async () => dropZone.dispatchEvent(dragEnter));
  expect(dropZone.getAttribute("data-dragging")).toBe("true");

  const dropEvent = new Event("drop", { bubbles: true, cancelable: true }) as Event & {
    dataTransfer: { files: File[] };
  };
  Object.defineProperty(dropEvent, "dataTransfer", { value: { files: [file] } });
  await act(async () => {
    dropZone.dispatchEvent(dropEvent);
    await Promise.resolve();
  });

  await vi.waitFor(() => {
    expect(textarea.value).toBe("-----BEGIN PRIVATE KEY-----\nxyz\n-----END PRIVATE KEY-----\n");
  });
  expect(dropZone.getAttribute("data-dragging")).toBeNull();
  expect(host.textContent).toContain("Loaded client.key");
});

it("rejects oversized PEM files (> 64 KB) and binary uploads", async () => {
  await act(async () =>
    root.render(renderWithQuery(<ComputerMachineForm provider={incusProvider} onSubmit={vi.fn()} />)),
  );

  const input = fileInputFor("Client certificate");
  const huge = makeFile("A".repeat(64 * 1024 + 1), "huge.crt");
  Object.defineProperty(input, "files", { value: [huge], configurable: true });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await Promise.resolve();
  });
  await vi.waitFor(() => expect(host.textContent).toContain("64 KB or smaller"));
  expect(fieldByLabel<HTMLTextAreaElement>("Client certificate").value).toBe("");

  const binary = makeFile(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]), "bad.bin");
  Object.defineProperty(input, "files", { value: [binary], configurable: true });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await Promise.resolve();
  });
  await vi.waitFor(() => expect(host.textContent).toContain("valid UTF-8 text"));
});

it("preserves saved secrets on edit until the URL changes", async () => {
  const onSubmit = vi.fn();
  await act(async () =>
    root.render(
      renderWithQuery(
        <ComputerMachineForm provider={incusProvider} machine={existingIncus} onSubmit={onSubmit} />,
      ),
    ),
  );

  const cert = fieldByLabel<HTMLTextAreaElement>("Client certificate");
  const serverCert = fieldByLabel<HTMLTextAreaElement>("Server certificate");
  expect(cert.placeholder).toBe("Saved: leave blank to keep");
  expect(cert.required).toBe(false);
  expect(serverCert.placeholder).toBe("");

  await act(async () => host.querySelector("form")?.requestSubmit());
  expect(onSubmit).toHaveBeenCalledWith({
    name: "M4 LAN Incus",
    providerKind: "incus",
    values: {
      url: "https://192.168.1.50:8443",
      project: "rakazo",
      cpuLimit: "4",
      memoryLimit: "4GiB",
    },
    defaults: {
      project: "rakazo",
      cpuLimit: "4",
      memoryLimit: "4GiB",
    },
  });

  await act(async () =>
    setControlValue(fieldByLabel("Incus API URL"), "https://100.71.218.115:8443"),
  );
  expect(cert.required).toBe(true);
  expect(cert.placeholder).toBe("");
});

it("runs live Test connection without saving and displays success and error diagnostics", async () => {
  const onSubmit = vi.fn();
  testMachine.mockResolvedValueOnce({
    ok: true,
    latencyMs: 18,
    hostAddress: "192.168.1.50",
    details: { project: "rakazo", instanceCount: 2 },
  });

  await act(async () =>
    root.render(
      renderWithQuery(
        <ComputerMachineForm provider={incusProvider} machine={existingIncus} onSubmit={onSubmit} />,
      ),
    ),
  );

  await act(async () => buttonByText("Test connection").click());
  await vi.waitFor(() => {
    const notice = host.querySelector('[role="status"]');
    expect(notice?.textContent).toContain("Connected");
    expect(notice?.textContent).toContain("18 ms");
    expect(notice?.textContent).toContain("project rakazo");
    expect(notice?.textContent).toContain("2 instances");
  });
  expect(testMachine).toHaveBeenCalledWith({
    providerKind: "incus",
    machineId: "machine-1",
    values: {
      url: "https://192.168.1.50:8443",
      project: "rakazo",
      cpuLimit: "4",
      memoryLimit: "4GiB",
    },
  });
  expect(onSubmit).not.toHaveBeenCalled();

  // Editing a field clears the stale success notice.
  await act(async () => setControlValue(fieldByLabel("Project"), "other"));
  expect(host.querySelector('[role="status"]')).toBeNull();

  // Failure response renders inline error notice.
  testMachine.mockResolvedValueOnce({
    ok: false,
    latencyMs: 5,
    message: "TLS certificate mismatch",
  });
  await act(async () => buttonByText("Test connection").click());
  await vi.waitFor(() => {
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("TLS certificate mismatch");
  });
  expect(onSubmit).not.toHaveBeenCalled();
});

it("disables fieldset and buttons while submitting or externally pending, and surfaces submit errors", async () => {
  const pendingSubmit = deferred<void>();
  const onSubmit = vi.fn().mockReturnValueOnce(pendingSubmit.promise);

  await act(async () =>
    root.render(
      renderWithQuery(
        <ComputerMachineForm
          provider={incusProvider}
          machine={existingIncus}
          onSubmit={onSubmit}
          onCancel={vi.fn()}
        />,
      ),
    ),
  );

  await act(async () => host.querySelector("form")?.requestSubmit());
  expect(host.querySelector("fieldset")?.disabled).toBe(true);
  expect(buttonByText("Test connection").disabled).toBe(true);
  expect(buttonByText("Cancel").disabled).toBe(true);
  expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);

  await act(async () => pendingSubmit.reject(new Error("Could not reach server")));
  await vi.waitFor(() => {
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not reach server");
  });
  expect(host.querySelector("fieldset")?.disabled).toBe(false);

  await act(async () =>
    root.render(
      renderWithQuery(
        <ComputerMachineForm
          provider={incusProvider}
          machine={existingIncus}
          onSubmit={onSubmit}
          pending
        />,
      ),
    ),
  );
  expect(host.querySelector("fieldset")?.disabled).toBe(true);
  expect(buttonByText("Test connection").disabled).toBe(true);
});
