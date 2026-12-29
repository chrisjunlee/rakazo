// @vitest-environment jsdom
import type {
  ComputerMachineDetail,
  ComputerMachineListResult,
  ComputerProviderDescriptor,
} from "@rakazo/contracts";
import { COMPUTER_MACHINE_IN_USE_ERROR } from "@rakazo/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ComputerMachinesSettings } from "./ComputerMachinesSettings";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("@rakazo/ui-web", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@rakazo/ui-web")>()),
  toast,
}));

const machinesRpc = vi.hoisted(() => ({
  list: vi.fn(),
  get: vi.fn(),
  test: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  setDefault: vi.fn(),
  delete: vi.fn(),
}));
const meRpc = vi.hoisted(() => vi.fn(async () => ({ sandboxProvider: "incus" })));

vi.mock("../../lib/query/rpc", () => {
  const rpc = {
    me: meRpc,
    cloudAccounts: { list: vi.fn(async () => []) },
    get computerMachines() {
      return { ...machinesRpc };
    },
  };
  return { rpc, rpcForSpace: () => rpc, createSpaceRpc: () => rpc, selectedSpaceId: () => null };
});

const incusDescriptor: ComputerProviderDescriptor = {
  id: "incus",
  displayName: "Incus",
  capabilities: { perAccount: false, signIn: false },
  fields: [
    { key: "apiUrl", label: "Incus API URL", kind: "url", required: true },
    { key: "clientCert", label: "Client certificate", kind: "secret", format: "pem", required: true },
    { key: "clientKey", label: "Client private key", kind: "secret", format: "pem", required: true },
    { key: "project", label: "Project", kind: "text", required: false },
  ],
};

const e2bDescriptor: ComputerProviderDescriptor = {
  id: "e2b",
  displayName: "E2B",
  capabilities: { perAccount: false, signIn: false },
  fields: [{ key: "apiKey", label: "API key", kind: "secret", required: true }],
};

const boatDescriptor: ComputerProviderDescriptor = {
  id: "boat",
  displayName: "Boat",
  capabilities: { perAccount: true, signIn: true },
  fields: [{ key: "apiKey", label: "API key", kind: "secret", required: true }],
};

const baseList: ComputerMachineListResult = {
  defaultMachineId: "env:docker",
  canManage: true,
  providers: [e2bDescriptor, boatDescriptor, incusDescriptor],
  machines: [
    {
      id: "env:docker",
      name: "Local Docker",
      providerKind: "docker",
      displayName: "Docker",
      source: "env",
      locality: "local",
      hostAddress: null,
      isDefault: true,
      assignedBotCount: 0,
      defaults: {},
      supportsResourceOverrides: false,
      supportsVpn: true,
    },
    {
      id: "env:incus",
      name: "Incus (Environment)",
      providerKind: "incus",
      displayName: "Incus",
      source: "env",
      locality: "remote",
      hostAddress: "100.71.218.115",
      isDefault: false,
      assignedBotCount: 1,
      defaults: { project: "rakazo" },
      supportsResourceOverrides: true,
      supportsVpn: false,
    },
    {
      id: "m-zeta",
      name: "Zeta Cloud",
      providerKind: "e2b",
      displayName: "E2B",
      source: "ui",
      locality: "remote",
      hostAddress: "api.e2b.dev",
      isDefault: false,
      assignedBotCount: 0,
      defaults: {},
      supportsResourceOverrides: false,
      supportsVpn: false,
    },
    {
      id: "m-alpha",
      name: "M4 LAN Incus",
      providerKind: "incus",
      displayName: "Incus",
      source: "ui",
      locality: "remote",
      hostAddress: "192.168.1.50",
      isDefault: false,
      assignedBotCount: 2,
      defaults: { project: "rakazo" },
      supportsResourceOverrides: true,
      supportsVpn: false,
    },
  ],
};

const m4Detail: ComputerMachineDetail = {
  ...baseList.machines[3]!,
  values: { apiUrl: "https://192.168.1.50:8443", project: "rakazo" },
  savedSecrets: { clientCert: true, clientKey: true },
};

const zetaDetail: ComputerMachineDetail = {
  ...baseList.machines[2]!,
  values: {},
  savedSecrets: { apiKey: true },
};

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function setInput(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

async function renderSettings(onSubpageChange?: (active: boolean) => void) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <ComputerMachinesSettings onSubpageChange={onSubpageChange} />
      </QueryClientProvider>,
    );
  });
  await vi.waitFor(() => {
    expect(host.querySelector('[data-testid="computer-machines"]')).not.toBeNull();
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => {};
  }
  vi.clearAllMocks();
  machinesRpc.list.mockResolvedValue(baseList);
  machinesRpc.get.mockImplementation(async ({ id }: { id: string }) =>
    id === "m-alpha" ? m4Detail : zetaDetail,
  );
  machinesRpc.test.mockResolvedValue({
    ok: true,
    latencyMs: 18,
    details: { project: "rakazo", instanceCount: 2 },
  });
  machinesRpc.create.mockResolvedValue(m4Detail);
  machinesRpc.update.mockResolvedValue(m4Detail);
  machinesRpc.setDefault.mockImplementation(async ({ machineId }: { machineId: string }) => ({
    ...baseList,
    defaultMachineId: machineId,
    machines: baseList.machines.map((machine) => ({
      ...machine,
      isDefault: machine.id === machineId,
    })),
  }));
  machinesRpc.delete.mockResolvedValue({
    ...baseList,
    machines: baseList.machines.filter((machine) => machine.id !== "m-zeta"),
  });

  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("ComputerMachinesSettings", () => {
  it("lists env machines with Env badge first and UI machines sorted alphabetically", async () => {
    await renderSettings();

    const rows = [...host.querySelectorAll('[data-testid^="computer-machine-"]')];
    expect(rows.map((row) => row.getAttribute("data-testid"))).toEqual([
      "computer-machine-env:docker",
      "computer-machine-env:incus",
      "computer-machine-m-alpha",
      "computer-machine-m-zeta",
    ]);

    const docker = rows[0]!;
    expect(docker.textContent).toContain("Local Docker");
    expect(docker.textContent).toContain("Built-in");
    expect(docker.textContent).toContain("Local");
    expect(docker.textContent).toContain("Env");
    expect(docker.textContent).toContain("Default");
    expect(docker.querySelector("button")).toBeNull();

    const envIncus = rows[1]!;
    expect(envIncus.textContent).toContain("Incus (Environment)");
    expect(envIncus.textContent).toContain("100.71.218.115");
    expect(envIncus.textContent).toContain("Env");
    expect(envIncus.textContent).toContain("1 bot");

    const m4 = rows[2]!;
    expect(m4.textContent).toContain("M4 LAN Incus");
    expect(m4.textContent).toContain("Incus");
    expect(m4.textContent).toContain("192.168.1.50");
    expect(m4.textContent).toContain("2 bots");
    expect(m4.getAttribute("data-provider-kind")).toBe("incus");
    expect(m4.querySelector("button")).not.toBeNull();

    expect(host.textContent).toContain("Machines & providers");
    expect(host.textContent).toContain("Default for new bots");
  });

  it("hides admin mutation controls for non-admins", async () => {
    machinesRpc.list.mockResolvedValue({ ...baseList, canManage: false });
    await renderSettings();

    expect(host.querySelector('[data-testid="add-computer-machine"]')).toBeNull();
    expect(host.querySelector('[data-testid="default-computer-machine"]')).toBeNull();
    expect(host.querySelector('[data-testid="computer-machine-m-alpha"] button')).toBeNull();
    expect(host.textContent).toContain("Default for new bots");
    expect(host.textContent).toContain("Local Docker");
  });

  it("opens searchable Add machine / provider popover with Incus first and creates a machine", async () => {
    const onSubpageChange = vi.fn();
    await renderSettings(onSubpageChange);

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="add-computer-machine"]')?.click();
    });

    const items = [...document.querySelectorAll('[data-slot="command-item"]')];
    expect(items.map((item) => item.textContent?.trim())).toEqual(["Incus", "Boat", "E2B"]);

    const search = document.querySelector<HTMLInputElement>('input[type="search"], input[cmdk-input], input[placeholder="Search"]');
    expect(search).not.toBeNull();
    await act(async () => setInput(search!, "e2b"));
    const filtered = [...document.querySelectorAll('[data-slot="command-item"]')];
    expect(filtered.map((item) => item.textContent?.trim())).toEqual(["E2B"]);

    await act(async () => (filtered[0] as HTMLElement).click());
    expect(onSubpageChange).toHaveBeenCalledWith(true);
    expect(host.querySelector('[data-testid="computer-machine-page"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="computer-machine-form"]')).not.toBeNull();

    const nameInput = host.querySelector<HTMLInputElement>('input[type="text"]')!;
    const keyInput = host.querySelector<HTMLInputElement>('input[type="password"]')!;
    await act(async () => {
      setInput(nameInput, "Prod E2B");
      setInput(keyInput, "e2b_secret_123");
    });

    await act(async () => {
      host.querySelector("form")?.requestSubmit();
    });

    await vi.waitFor(() => expect(machinesRpc.create).toHaveBeenCalledOnce());
    expect(machinesRpc.create).toHaveBeenCalledWith({
      name: "Prod E2B",
      providerKind: "e2b",
      values: { apiKey: "e2b_secret_123" },
      defaults: {},
    });
    expect(toast.success).toHaveBeenCalledWith("Machine added");
    expect(onSubpageChange).toHaveBeenLastCalledWith(false);
  });

  it("changes the default machine for new bots via OptionSelect", async () => {
    await renderSettings();

    const trigger = host.querySelector<HTMLElement>('[data-testid="default-computer-machine"]')!;
    await act(async () => trigger.click());
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (node) => node.textContent === "M4 LAN Incus",
    );
    expect(option).not.toBeUndefined();
    await act(async () => option!.click());

    await vi.waitFor(() =>
      expect(machinesRpc.setDefault).toHaveBeenCalledWith({ machineId: "m-alpha" }),
    );
    expect(toast.success).toHaveBeenCalledWith("Default machine updated");
  });

  it("opens edit sub-page, supports Back navigation, and deletes unassigned machine", async () => {
    const onSubpageChange = vi.fn();
    await renderSettings(onSubpageChange);

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="computer-machine-m-zeta"] button')?.click();
    });
    expect(onSubpageChange).toHaveBeenCalledWith(true);
    await vi.waitFor(() =>
      expect(host.querySelector('[data-testid="computer-machine-form"]')).not.toBeNull(),
    );

    // Back returns to list without deleting.
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="settings-back"]')?.click();
    });
    expect(onSubpageChange).toHaveBeenLastCalledWith(false);
    expect(host.querySelector('[data-testid="computer-machines"]')).not.toBeNull();

    // Open again and delete unassigned machine.
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="computer-machine-m-zeta"] button')?.click();
    });
    await vi.waitFor(() =>
      expect(host.querySelector('[data-testid="delete-computer-machine"]')).not.toBeNull(),
    );
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="delete-computer-machine"]')?.click();
    });

    const confirm = [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find(
      (button) => button.textContent?.includes("Delete machine"),
    );
    expect(confirm).not.toBeUndefined();
    expect(confirm!.disabled).toBe(false);
    await act(async () => confirm!.click());

    await vi.waitFor(() =>
      expect(machinesRpc.delete).toHaveBeenCalledWith({ id: "m-zeta" }),
    );
    expect(toast.success).toHaveBeenCalledWith("Machine deleted");
  });

  it("blocks deletion of an assigned machine until bots are reassigned", async () => {
    await renderSettings();

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="computer-machine-m-alpha"] button')?.click();
    });
    await vi.waitFor(() =>
      expect(host.querySelector('[data-testid="delete-computer-machine"]')).not.toBeNull(),
    );
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="delete-computer-machine"]')?.click();
    });

    const dialog = document.querySelector('[role="alertdialog"]')!;
    expect(dialog.textContent).toContain("2 bots are currently assigned");
    const confirm = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
      button.textContent?.includes("Reassign & delete"),
    )!;
    expect(confirm.disabled).toBe(true);

    // Choose Local Docker as reassignment target.
    const select = dialog.querySelector<HTMLElement>('[data-testid="delete-machine-reassign"]')!;
    await act(async () => select.click());
    const target = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (node) => node.textContent === "Local Docker",
    );
    await act(async () => target!.click());
    expect(confirm.disabled).toBe(false);

    await act(async () => confirm.click());
    await vi.waitFor(() =>
      expect(machinesRpc.delete).toHaveBeenCalledWith({
        id: "m-alpha",
        reassignToMachineId: "env:docker",
      }),
    );
  });

  it("switches to reassignment flow when server returns MACHINE_IN_USE conflict", async () => {
    machinesRpc.delete.mockRejectedValueOnce({
      code: "CONFLICT",
      message: "Machine is still assigned to 1 bot(s).",
      data: {
        code: COMPUTER_MACHINE_IN_USE_ERROR,
        bots: [{ id: "bot-1", name: "Builder" }],
      },
    });
    await renderSettings();

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="computer-machine-m-zeta"] button')?.click();
    });
    await vi.waitFor(() =>
      expect(host.querySelector('[data-testid="delete-computer-machine"]')).not.toBeNull(),
    );
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="delete-computer-machine"]')?.click();
    });

    const dialog = document.querySelector('[role="alertdialog"]')!;
    const deleteBtn = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
      button.textContent?.includes("Delete machine"),
    )!;
    await act(async () => deleteBtn.click());

    await vi.waitFor(() => expect(dialog.textContent).toContain("Builder"));
    const reassignBtn = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
      button.textContent?.includes("Reassign & delete"),
    )!;
    expect(reassignBtn.disabled).toBe(true);
  });
});
