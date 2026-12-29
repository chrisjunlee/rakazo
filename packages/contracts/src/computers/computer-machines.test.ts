import { describe, expect, it } from "vitest";
import { ComputerProviderDescriptorSchema, ComputerStatusSchema } from "./computer.js";
import type {
  ComputerMachineCreateInput,
  ComputerMachineDefaults,
  ComputerMachineDeleteInput,
  ComputerMachineDetail,
  ComputerMachineListResult,
  ComputerMachineSetDefaultInput,
  ComputerMachineSummary,
  ComputerMachineTestInput,
  ComputerMachineTestResult,
  ComputerMachineUpdateInput,
  ComputerResourceOverrides,
  SwitchBotComputerMachineInput,
  SwitchBotComputerMachineResult,
} from "./computer-machines.js";
import {
  COMPUTER_MACHINE_IN_USE_ERROR,
  ComputerMachineCreateInputSchema,
  ComputerMachineDefaultsSchema,
  ComputerMachineDeleteInputSchema,
  ComputerMachineDetailSchema,
  ComputerMachineListResultSchema,
  ComputerMachineSetDefaultInputSchema,
  ComputerMachineSummarySchema,
  ComputerMachineTestInputSchema,
  ComputerMachineTestResultSchema,
  ComputerMachineUpdateInputSchema,
  ComputerResourceOverridesSchema,
  SwitchBotComputerMachineInputSchema,
  SwitchBotComputerMachineResultSchema,
} from "./computer-machines.js";

describe("computer machine contracts", () => {
  it("accepts PEM format on provider fields and allowPrivateUrls on descriptors", () => {
    const parsed = ComputerProviderDescriptorSchema.parse({
      id: "incus",
      displayName: "Incus",
      fields: [
        {
          key: "clientCert",
          label: "Client certificate",
          kind: "secret",
          format: "pem",
          required: true,
        },
      ],
      capabilities: { perAccount: false, signIn: false, allowPrivateUrls: true },
    });
    expect(parsed.fields[0]?.format).toBe("pem");
    expect(parsed.capabilities.allowPrivateUrls).toBe(true);
  });

  it("supports extended ComputerStatus host metadata while remaining backward compatible", () => {
    const base = {
      botId: "bot-1",
      mode: "dedicated",
      kind: "incus",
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
    };

    const legacy = ComputerStatusSchema.parse({
      ...base,
      host: { locality: "local" },
    });
    expect(legacy.host).toEqual({ locality: "local" });

    const extended = ComputerStatusSchema.parse({
      ...base,
      host: {
        locality: "remote",
        address: "100.71.218.115",
        machineId: "cm_m4",
        machineName: "M4 LAN Incus",
        providerKind: "incus",
        envPinned: false,
      },
    });
    expect(extended.host?.machineId).toBe("cm_m4");
    expect(extended.host?.machineName).toBe("M4 LAN Incus");
    expect(extended.host?.providerKind).toBe("incus");
    expect(extended.host?.envPinned).toBe(false);
  });

  it("parses machine summaries, details, test results, defaults, and overrides", () => {
    const overrides: ComputerResourceOverrides = ComputerResourceOverridesSchema.parse({
      cpuLimit: " 4 ",
      memoryLimit: "8GiB",
      processLimit: "2048",
      computerImage: "rakazo/computer:latest",
    });
    expect(overrides.cpuLimit).toBe("4");
    expect(ComputerResourceOverridesSchema.safeParse({ cpuLimit: "   " }).success).toBe(false);

    const defaults: ComputerMachineDefaults = ComputerMachineDefaultsSchema.parse({
      project: " rakazo ",
      ...overrides,
    });
    expect(defaults.project).toBe("rakazo");

    const summary: ComputerMachineSummary = ComputerMachineSummarySchema.parse({
      id: "cm_m4",
      name: "M4 LAN Incus",
      providerKind: "incus",
      displayName: "Incus",
      source: "ui",
      locality: "remote",
      hostAddress: "100.71.218.115",
      isDefault: true,
      assignedBotCount: 2,
      defaults,
      supportsResourceOverrides: true,
      supportsVpn: false,
    });
    expect(summary.isDefault).toBe(true);

    const detail: ComputerMachineDetail = ComputerMachineDetailSchema.parse({
      ...summary,
      values: { url: "https://100.71.218.115:8443", project: "rakazo" },
      savedSecrets: { clientCert: true, clientKey: true },
    });
    expect(detail.savedSecrets.clientCert).toBe(true);

    const testResult: ComputerMachineTestResult = ComputerMachineTestResultSchema.parse({
      ok: true,
      latencyMs: 42,
      hostAddress: "100.71.218.115",
      details: { project: "rakazo", instanceCount: 3 },
    });
    expect(testResult.details?.instanceCount).toBe(3);
    expect(ComputerMachineTestResultSchema.safeParse({ ok: false, latencyMs: -1 }).success).toBe(
      false,
    );

    const list: ComputerMachineListResult = ComputerMachineListResultSchema.parse({
      machines: [summary],
      defaultMachineId: summary.id,
      canManage: true,
      providers: [],
    });
    expect(list.defaultMachineId).toBe("cm_m4");
  });

  it("validates machine pool CRUD and lossless switch payloads", () => {
    expect(COMPUTER_MACHINE_IN_USE_ERROR).toMatch(/^[A-Z_]+$/);

    const testInput: ComputerMachineTestInput = ComputerMachineTestInputSchema.parse({
      providerKind: "incus",
      machineId: "cm_m4",
    });
    expect(testInput.values).toEqual({});

    const createInput: ComputerMachineCreateInput = ComputerMachineCreateInputSchema.parse({
      name: "  M4 LAN Incus  ",
      providerKind: "incus",
      values: { url: "https://100.71.218.115:8443" },
      defaults: { project: "default" },
      isDefault: false,
      verify: true,
    });
    expect(createInput.name).toBe("M4 LAN Incus");
    expect(
      ComputerMachineCreateInputSchema.safeParse({
        name: "x".repeat(65),
        providerKind: "incus",
      }).success,
    ).toBe(false);

    const updateInput: ComputerMachineUpdateInput = ComputerMachineUpdateInputSchema.parse({
      id: "cm_m4",
      isDefault: true,
    });
    expect(updateInput.isDefault).toBe(true);

    const setDefaultInput: ComputerMachineSetDefaultInput =
      ComputerMachineSetDefaultInputSchema.parse({
        machineId: "env:docker",
      });
    expect(setDefaultInput.machineId).toBe("env:docker");

    const deleteInput: ComputerMachineDeleteInput = ComputerMachineDeleteInputSchema.parse({
      id: "cm_m4",
      reassignToMachineId: "env:docker",
    });
    expect(deleteInput.reassignToMachineId).toBe("env:docker");

    const switchInput: SwitchBotComputerMachineInput = SwitchBotComputerMachineInputSchema.parse({
      botId: "bot-1",
      machineId: "env:docker",
      overrides: null,
    });
    expect(switchInput.machineId).toBe("env:docker");
    expect(switchInput.mode).toBe("switch_now");

    const nextStartInput = SwitchBotComputerMachineInputSchema.parse({
      botId: "bot-1",
      machineId: "cm_m4",
      overrides: { cpuLimit: "4" },
      mode: "next_start",
      enableDedicatedIfTeam: true,
      allowLastSavedFallback: false,
    });
    expect(nextStartInput.mode).toBe("next_start");
    expect(nextStartInput.enableDedicatedIfTeam).toBe(true);

    const savedResult: SwitchBotComputerMachineResult = SwitchBotComputerMachineResultSchema.parse({
      status: "saved",
      botId: "bot-1",
      machineId: "cm_m4",
      overrides: null,
      promotedToDedicated: true,
    });
    expect(savedResult.status).toBe("saved");

    const pendingResult: SwitchBotComputerMachineResult =
      SwitchBotComputerMachineResultSchema.parse({
        status: "pending_restart",
        botId: "bot-1",
        computerId: "cmp-1",
        machineId: "cm_m4",
        overrides: { cpuLimit: "4" },
      });
    expect(pendingResult.status).toBe("pending_restart");

    const failedResult: SwitchBotComputerMachineResult = SwitchBotComputerMachineResultSchema.parse(
      {
        status: "save_failed",
        botId: "bot-1",
        computerId: "cmp-1",
        reason: "unavailable",
        lastSavedAt: "2026-12-30T00:00:00.000Z",
        canFallbackToLastSaved: true,
      },
    );
    expect(failedResult.status).toBe("save_failed");

    const switchResult: SwitchBotComputerMachineResult = SwitchBotComputerMachineResultSchema.parse(
      {
        status: "switched",
        botId: "bot-1",
        computerId: "cmp-1",
        machineId: "env:docker",
        overrides: null,
        homeRevision: "rev-2",
        computerStatus: {
          botId: "bot-1",
          kind: "docker",
          mode: "dedicated",
          state: "running",
          controlHolder: "none",
          controlBotId: null,
          screenAvailable: true,
          screenWidth: 1280,
          screenHeight: 720,
          canUpdate: false,
          terminalAvailable: true,
          takeoverRequested: false,
          busyBotName: null,
          homeRevision: "rev-2",
        },
      },
    );
    expect(switchResult.status).toBe("switched");
    if (switchResult.status === "switched") {
      expect(switchResult.homeRevision).toBe("rev-2");
    }
  });
});
