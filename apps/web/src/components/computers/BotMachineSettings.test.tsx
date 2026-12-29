// @vitest-environment jsdom
import type {
  Bot,
  ComputerMachineDetail,
  ComputerMachineListResult,
  ComputerMachineSummary,
  ComputerProviderDescriptor,
  ComputerStatus,
} from "@rakazo/contracts";
import { deferred, flush } from "@rakazo/core/test-async";
import { TooltipProvider } from "@rakazo/ui-web";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BotMachineSettings } from "./BotMachineSettings";
import { needsSwitchConfirmation } from "./BotMachineSwitchDialog";

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  test: vi.fn(),
  switchComputerMachine: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock("../../lib/query/rpc", () => ({
  rpc: {
    me: {
      key: vi.fn(),
    },
    cloudAccounts: {
      key: vi.fn(),
    },
    computer: {
      status: vi.fn(async () => ({ state: "stopped" })),
    },
    computerMachines: {
      list: (...args: unknown[]) => mocks.list(...args),
      get: (...args: unknown[]) => mocks.get(...args),
      create: (...args: unknown[]) => mocks.create(...args),
      update: (...args: unknown[]) => mocks.update(...args),
      test: (...args: unknown[]) => mocks.test(...args),
    },
    bots: {
      switchComputerMachine: (...args: unknown[]) => mocks.switchComputerMachine(...args),
    },
  },
  rpcForSpace: () => ({
    me: vi.fn(async () => null),
    cloudAccounts: {
      list: vi.fn(async () => []),
    },
    computer: {
      status: vi.fn(async () => ({ state: "stopped" })),
    },
    computerMachines: {
      list: (...args: unknown[]) => mocks.list(...args),
      get: (...args: unknown[]) => mocks.get(...args),
      create: (...args: unknown[]) => mocks.create(...args),
      update: (...args: unknown[]) => mocks.update(...args),
      test: (...args: unknown[]) => mocks.test(...args),
    },
    bots: {
      switchComputerMachine: (...args: unknown[]) => mocks.switchComputerMachine(...args),
    },
  }),
  createSpaceRpc: () => ({
    me: vi.fn(async () => null),
    cloudAccounts: {
      list: vi.fn(async () => []),
    },
    computer: {
      status: vi.fn(async () => ({ state: "stopped" })),
    },
    computerMachines: {
      list: (...args: unknown[]) => mocks.list(...args),
      get: (...args: unknown[]) => mocks.get(...args),
      create: (...args: unknown[]) => mocks.create(...args),
      update: (...args: unknown[]) => mocks.update(...args),
      test: (...args: unknown[]) => mocks.test(...args),
    },
    bots: {
      switchComputerMachine: (...args: unknown[]) => mocks.switchComputerMachine(...args),
    },
  }),
  selectedSpaceId: () => "space-1",
}));

vi.mock("./ComputerMachineForm", () => ({
  ComputerMachineForm: ({
    provider,
    machine,
    onSubmit,
    onCancel,
  }: {
    provider: ComputerProviderDescriptor;
    machine?: ComputerMachineDetail;
    onSubmit: (input: {
      name: string;
      providerKind: string;
      values: Record<string, string>;
      defaults: Record<string, string>;
    }) => Promise<void> | void;
    onCancel?: () => void;
  }) => (
    <div data-testid="mock-machine-form" data-provider={provider.id} data-machine={machine?.id ?? "new"}>
      <button
        type="button"
        data-testid="mock-machine-form-submit"
        onClick={() =>
          void onSubmit({
            name: machine ? "M4 LAN Incus Updated" : "M4 Studio Incus",
            providerKind: provider.id,
            values: { url: "https://100.71.218.120:8443" },
            defaults: { cpuLimit: "4", memoryLimit: "8GiB" },
          })
        }
      >
        Submit
      </button>
      {onCancel ? (
        <button type="button" onClick={onCancel}>
          Cancel form
        </button>
      ) : null}
    </div>
  ),
}));

vi.mock("@rakazo/ui-web", async (importOriginal) => {
  const original = await importOriginal<typeof import("@rakazo/ui-web")>();
  return {
    ...original,
    toast: { success: (...args: unknown[]) => mocks.toastSuccess(...args), error: vi.fn() },
  };
});

const incusProvider: ComputerProviderDescriptor = {
  id: "incus",
  displayName: "Incus",
  capabilities: { perAccount: false, signIn: false, allowPrivateUrls: true },
  fields: [
    { key: "url", label: "Incus API URL", kind: "url", required: true },
  ],
};

const dockerMachine: ComputerMachineSummary = {
  id: "env:docker",
  name: "Local Docker",
  providerKind: "docker",
  displayName: "Docker",
  source: "env",
  locality: "local",
  hostAddress: null,
  isDefault: true,
  assignedBotCount: 1,
  defaults: {},
  supportsResourceOverrides: false,
  supportsVpn: true,
};

const incusMachine: ComputerMachineSummary = {
  id: "cm_m4",
  name: "M4 LAN Incus",
  providerKind: "incus",
  displayName: "Incus",
  source: "ui",
  locality: "remote",
  hostAddress: "100.71.218.115",
  isDefault: false,
  assignedBotCount: 2,
  defaults: { cpuLimit: "2", memoryLimit: "4GiB" },
  supportsResourceOverrides: true,
  supportsVpn: false,
};

function makeList(overrides: Partial<ComputerMachineListResult> = {}): ComputerMachineListResult {
  return {
    machines: [dockerMachine, incusMachine],
    defaultMachineId: "env:docker",
    canManage: true,
    providers: [incusProvider],
    ...overrides,
  };
}

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: "bot-1",
    spaceId: "space-1",
    name: "Ada",
    title: "Helper",
    description: "",
    instructions: "",
    color: "ink",
    notifyOnFinish: true,
    pinned: false,
    sectionId: null,
    archivedAt: null,
    unread: false,
    parentBotId: null,
    memoryScope: null,
    threadId: "thread-1",
    preview: "",
    status: "idle",
    runErrorId: null,
    computerMode: "dedicated",
    computerMachineId: null,
    computerOverrides: null,
    updatedAt: "2026-12-30T00:00:00.000Z",
    createdAt: "2026-12-30T00:00:00.000Z",
    voiceId: null,
    autoSpeak: false,
    modelProvider: null,
    modelId: null,
    thinkingLevel: null,
    teamChatAmbientEnabled: false,
    teamChatRules: "",
    fleetManagement: true,
    replyMode: "chat",
    conversationMode: "shared",
    disabledBuiltinTools: [],
    webhookConfigured: false,
    spawnKey: null,
    ...overrides,
  };
}

function makeStatus(overrides: Partial<ComputerStatus> = {}): ComputerStatus {
  return {
    botId: "bot-1",
    computerId: "comp-1",
    mode: "dedicated",
    kind: "docker",
    state: "running",
    controlHolder: "none",
    controlBotId: null,
    takeoverRequested: false,
    screenAvailable: true,
    screenWidth: 1280,
    screenHeight: 720,
    homeRevision: "rev-1",
    busyBotName: null,
    canUpdate: true,
    terminalAvailable: true,
    host: {
      locality: "local",
      machineId: "env:docker",
      machineName: "Local Docker",
      providerKind: "docker",
    },
    ...overrides,
  };
}

describe("needsSwitchConfirmation", () => {
  it("requires confirmation for team-to-dedicated promotion or existing computers", () => {
    expect(
      needsSwitchConfirmation({
        isTeamBot: true,
        targetMachineId: "cm_m4",
      }),
    ).toBe(true);
    expect(
      needsSwitchConfirmation({
        isTeamBot: false,
        targetMachineId: "cm_m4",
        computerStatus: makeStatus({ state: "stopped", homeRevision: "empty" }),
      }),
    ).toBe(false);
    expect(
      needsSwitchConfirmation({
        isTeamBot: false,
        targetMachineId: "cm_m4",
        computerStatus: makeStatus({ state: "stopped", homeRevision: "rev-2" }),
      }),
    ).toBe(true);
    expect(
      needsSwitchConfirmation({
        isTeamBot: false,
        targetMachineId: "cm_m4",
        computerStatus: makeStatus({ state: "running", homeRevision: "empty" }),
      }),
    ).toBe(true);
  });
});

describe("BotMachineSettings", () => {
  let container: HTMLDivElement;
  let root: Root;
  let queryClient: QueryClient;

  beforeEach(() => {
    vi.clearAllMocks();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mocks.list.mockResolvedValue(makeList());
    mocks.get.mockResolvedValue({
      ...incusMachine,
      values: { url: "https://100.71.218.115:8443" },
      savedSecrets: { clientCert: true, clientKey: true },
    });
    mocks.create.mockResolvedValue({
      ...incusMachine,
      id: "cm_new",
      name: "M4 Studio Incus",
      hostAddress: "100.71.218.120",
      values: { url: "https://100.71.218.120:8443" },
      savedSecrets: {},
    });
    mocks.update.mockResolvedValue({
      ...incusMachine,
      name: "M4 LAN Incus Updated",
      values: { url: "https://100.71.218.115:8443" },
      savedSecrets: {},
    });
    mocks.switchComputerMachine.mockResolvedValue({
      status: "switched",
      botId: "bot-1",
      computerId: "comp-1",
      machineId: "cm_m4",
      overrides: null,
      homeRevision: "rev-2",
      computerStatus: makeStatus({ kind: "incus" }),
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function renderSettings(props: {
    bot?: Bot;
    computerHost?: ComputerStatus["host"];
    computerStatus?: ComputerStatus;
    vpnConfigured?: boolean;
    onChanged?: () => void;
  }) {
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <TooltipProvider>
            <BotMachineSettings bot={props.bot ?? makeBot()} {...props} />
          </TooltipProvider>
        </QueryClientProvider>,
      );
    });
    await act(flush);
  }

  async function selectOption(labelMatch: RegExp) {
    const trigger = container.querySelector<HTMLButtonElement>('[data-testid="bot-machine-select"]');
    expect(trigger).not.toBeNull();
    await act(async () => {
      trigger!.click();
    });
    await act(flush);
    const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
    const match = options.find((el) => labelMatch.test(el.textContent ?? ""));
    expect(match, `Option matching ${labelMatch} not found`).toBeDefined();
    await act(async () => {
      match!.click();
    });
    await act(flush);
  }

  function findButton(label: string | RegExp): HTMLButtonElement | undefined {
    return [...document.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
      typeof label === "string"
        ? btn.textContent?.trim() === label
        : label.test(btn.textContent?.trim() ?? ""),
    );
  }

  it("shows Env pinned badge and Docker-only VPN hint when applicable", async () => {
    await renderSettings({
      bot: makeBot({ computerMachineId: null }),
      computerHost: {
        locality: "remote",
        address: "100.71.218.115",
        machineId: "cm_m4",
        machineName: "M4 LAN Incus",
        providerKind: "incus",
        envPinned: true,
      },
      vpnConfigured: true,
    });

    expect(container.querySelector('[data-testid="bot-machine-env-pinned"]')?.textContent).toContain(
      "Env pinned",
    );
    expect(container.querySelector('[data-testid="bot-machine-vpn-hint"]')?.textContent).toContain(
      "Docker-only",
    );
  });

  it("hides admin Add/Edit controls when canManage is false", async () => {
    mocks.list.mockResolvedValue(makeList({ canManage: false }));
    await renderSettings({ bot: makeBot({ computerMachineId: "cm_m4" }) });

    expect(container.querySelector('[data-testid="bot-machine-edit"]')).toBeNull();
    const trigger = container.querySelector<HTMLButtonElement>('[data-testid="bot-machine-select"]');
    await act(async () => {
      trigger!.click();
    });
    await act(flush);
    const labels = [...document.querySelectorAll('[role="option"]')].map((el) => el.textContent);
    expect(labels.some((text) => text?.includes("Add machine"))).toBe(false);
    expect(labels.some((text) => text?.includes("Default (Local Docker)"))).toBe(true);
    expect(labels.some((text) => text?.includes("M4 LAN Incus (100.71.218.115)"))).toBe(true);
  });

  it("opens inline Add drawer, creates machine, and initiates bot switch flow", async () => {
    await renderSettings({
      bot: makeBot({ computerMachineId: null }),
      computerStatus: makeStatus({ state: "running", homeRevision: "rev-1" }),
    });

    await selectOption(/\+ Add machine/);
    expect(container.querySelector('[data-testid="bot-machine-inline-drawer"]')).not.toBeNull();

    const submitBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="mock-machine-form-submit"]',
    );
    await act(async () => {
      submitBtn!.click();
    });
    await act(flush);

    expect(mocks.create).toHaveBeenCalledWith({
      name: "M4 Studio Incus",
      providerKind: "incus",
      values: { url: "https://100.71.218.120:8443" },
      defaults: { cpuLimit: "4", memoryLimit: "8GiB" },
    });
    expect(
      document.querySelector('[data-testid="bot-machine-switch-dialog"]')?.textContent,
    ).toContain("Move computer to");
  });

  it("opens inline Edit drawer for selected UI machine and updates it", async () => {
    await renderSettings({ bot: makeBot({ computerMachineId: "cm_m4" }) });

    const editBtn = container.querySelector<HTMLButtonElement>('[data-testid="bot-machine-edit"]');
    expect(editBtn).not.toBeNull();
    await act(async () => {
      editBtn!.click();
    });
    await act(flush);

    expect(mocks.get).toHaveBeenCalledWith({ id: "cm_m4" });
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="mock-machine-form-submit"]')!
        .click();
    });
    await act(flush);

    expect(mocks.update).toHaveBeenCalledWith({
      id: "cm_m4",
      name: "M4 LAN Incus Updated",
      values: { url: "https://100.71.218.120:8443" },
      defaults: { cpuLimit: "4", memoryLimit: "8GiB" },
    });
  });

  it("supports Team-to-Dedicated confirm dialog, switch progress, and next_start mode", async () => {
    const onChanged = vi.fn();
    mocks.switchComputerMachine.mockResolvedValueOnce({
      status: "pending_restart",
      botId: "bot-1",
      computerId: "comp-1",
      machineId: "cm_m4",
      overrides: null,
    });
    await renderSettings({
      bot: makeBot({ computerMode: "team", computerMachineId: null }),
      computerStatus: makeStatus({ mode: "team", state: "running", homeRevision: "rev-1" }),
      onChanged,
    });

    await selectOption(/M4 LAN Incus/);
    const dialog = document.querySelector('[data-testid="bot-machine-switch-dialog"]');
    expect(dialog?.textContent).toContain("Move computer to M4 LAN Incus?");
    expect(dialog?.textContent).toContain("/home files will be saved and migrated automatically");
    expect(dialog?.textContent).toContain("enable Own computer");

    await act(async () => {
      findButton("Save for next start")!.click();
    });
    await act(flush);

    expect(mocks.switchComputerMachine).toHaveBeenCalledWith({
      botId: "bot-1",
      machineId: "cm_m4",
      overrides: null,
      mode: "next_start",
      enableDedicatedIfTeam: true,
    });
    expect(onChanged).toHaveBeenCalledTimes(1);

    const hold = deferred<unknown>();
    mocks.switchComputerMachine.mockReturnValueOnce(hold.promise);
    await selectOption(/M4 LAN Incus/);
    await act(async () => {
      findButton("Switch & restart now")!.click();
    });
    expect(document.querySelector('[data-testid="bot-machine-switch-progress"]')?.textContent).toContain(
      "Saving /home…",
    );
    await act(async () => {
      hold.resolve({
        status: "switched",
        botId: "bot-1",
        computerId: "comp-1",
        machineId: "cm_m4",
        overrides: null,
        homeRevision: "rev-2",
        computerStatus: makeStatus({ kind: "incus" }),
      });
    });
    await act(flush);
  });

  it("handles save_failed recovery modal and allowLastSavedFallback", async () => {
    mocks.switchComputerMachine
      .mockResolvedValueOnce({
        status: "save_failed",
        botId: "bot-1",
        computerId: "comp-1",
        reason: "Remote host unreachable",
        lastSavedAt: "2026-12-30T01:00:00.000Z",
        canFallbackToLastSaved: true,
      })
      .mockResolvedValueOnce({
        status: "switched",
        botId: "bot-1",
        computerId: "comp-1",
        machineId: "cm_m4",
        overrides: null,
        homeRevision: "rev-1",
        computerStatus: makeStatus({ kind: "incus" }),
        usedLastSavedFallback: true,
      });

    await renderSettings({
      bot: makeBot({ computerMachineId: null }),
      computerStatus: makeStatus({ state: "running", homeRevision: "rev-1" }),
    });

    await selectOption(/M4 LAN Incus/);
    await act(async () => {
      findButton("Switch & restart now")!.click();
    });
    await act(flush);

    expect(document.body.textContent).toContain("Could not save /home from Local Docker");
    expect(document.body.textContent).toContain("Remote host unreachable");

    await act(async () => {
      findButton(/Switch using last saved \/home/)!.click();
    });
    await act(flush);

    expect(mocks.switchComputerMachine).toHaveBeenLastCalledWith({
      botId: "bot-1",
      machineId: "cm_m4",
      overrides: null,
      mode: "switch_now",
      allowLastSavedFallback: true,
    });
  });

  it("renders Overrides disclosure with inherited/custom summary, Reset, and Apply", async () => {
    await renderSettings({
      bot: makeBot({
        computerMachineId: "cm_m4",
        computerOverrides: { cpuLimit: "4", memoryLimit: "8GiB" },
      }),
      computerStatus: makeStatus({ state: "stopped", homeRevision: "empty" }),
    });

    const section = container.querySelector('[data-testid="bot-machine-overrides"]');
    expect(section?.textContent).toContain("Custom: 4 vCPU, 8GiB");

    const trigger = section!.querySelector<HTMLButtonElement>("button");
    await act(async () => {
      trigger!.click();
    });
    await act(flush);

    await act(async () => {
      findButton("Reset to machine defaults")!.click();
    });
    await act(flush);

    await act(async () => {
      findButton("Apply overrides")!.click();
    });
    await act(flush);

    expect(mocks.switchComputerMachine).toHaveBeenCalledWith({
      botId: "bot-1",
      machineId: "cm_m4",
      overrides: null,
      mode: "switch_now",
    });
  });
});
