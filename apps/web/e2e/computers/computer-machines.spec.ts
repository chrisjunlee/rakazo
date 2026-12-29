import { randomUUID } from "node:crypto";
import type { Route } from "@playwright/test";
import { expect, test } from "@playwright/test";
import {
  captureScreenshot,
  chooseOption,
  completeOnboarding,
  openBotSettings,
  openUserSettings,
  signup,
} from "../helpers/helpers";

const incusProvider = {
  id: "incus",
  displayName: "Incus",
  capabilities: { perAccount: false, signIn: false, allowPrivateUrls: true },
  fields: [
    {
      key: "apiUrl",
      label: "API URL",
      kind: "url",
      required: true,
      placeholder: "https://100.x.y.z:8443",
    },
    {
      key: "clientCert",
      label: "Client certificate",
      kind: "secret",
      format: "pem",
      required: true,
    },
    {
      key: "clientKey",
      label: "Client private key",
      kind: "secret",
      format: "pem",
      required: true,
    },
    {
      key: "serverCert",
      label: "Server certificate",
      kind: "secret",
      format: "pem",
      required: false,
    },
    {
      key: "project",
      label: "Project",
      kind: "text",
      required: false,
      placeholder: "default",
    },
    {
      key: "cpuLimit",
      label: "CPU limit",
      kind: "text",
      required: false,
      group: "defaults",
    },
    {
      key: "memoryLimit",
      label: "Memory limit",
      kind: "text",
      required: false,
      group: "defaults",
    },
  ],
};

async function adminComputers(route: Route) {
  const response = await route.fetch();
  const body = (await response.json()) as { json?: Record<string, unknown> };
  const me = (body.json?.me ?? body.json) as Record<string, unknown> | undefined;
  if (me) {
    me.sandboxProvider = "docker";
    me.isAdmin = true;
    me.computerSettingsEnabled = true;
  }
  await route.fulfill({ response, json: body });
}

test("admin adds, tests, and selects a computer machine in Settings -> Computers and switches a bot's machine", async ({
  page,
}, testInfo) => {
  await signup(
    page,
    `computer-machines-${randomUUID()}@rakazo.test`,
    "password12",
    "Machine Pool",
  );
  await completeOnboarding(page);
  await page.waitForURL(/\/app\/[^/]+$/);
  const botId = new URL(page.url()).pathname.split("/").at(-1)!;

  let defaultMachineId = "env:docker";
  const machines: Array<Record<string, unknown>> = [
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
  ];
  let botMachineId: string | null = null;
  let lastSwitchPayload: Record<string, unknown> | null = null;

  const listBody = () => ({
    json: {
      defaultMachineId,
      canManage: true,
      providers: [incusProvider],
      machines: machines.map((m) => ({
        ...m,
        isDefault: m.id === defaultMachineId,
      })),
    },
  });

  await page.route("**/rpc/me", adminComputers);
  await page.route("**/rpc/bootstrap", adminComputers);
  await page.route(/\/rpc\/computerProvider\/(account\/)?get(\?|$)/, (route) =>
    route.fulfill({
      json: {
        json: {
          provider: "default",
          defaultProvider: "docker",
          providers: [incusProvider],
          values: {},
          savedSecrets: {},
          signedIn: null,
        },
      },
    }),
  );
  await page.route(/\/rpc\/computerMachines\/list(\?|$)/, (route) =>
    route.fulfill({ json: listBody() }),
  );
  await page.route(/\/rpc\/computerMachines\/test(\?|$)/, (route) =>
    route.fulfill({
      json: {
        json: {
          ok: true,
          latencyMs: 24,
          hostAddress: "100.71.218.115",
          details: { project: "rakazo", instanceCount: 1 },
        },
      },
    }),
  );
  await page.route(/\/rpc\/computerMachines\/create(\?|$)/, async (route) => {
    const body = route.request().postDataJSON() as {
      json: {
        name: string;
        providerKind: string;
        defaults?: Record<string, string>;
      };
    };
    const created = {
      id: "machine-m4-incus",
      name: body.json.name,
      providerKind: body.json.providerKind,
      displayName: "Incus",
      source: "ui",
      locality: "remote",
      hostAddress: "100.71.218.115",
      isDefault: false,
      assignedBotCount: 0,
      defaults: body.json.defaults ?? {},
      supportsResourceOverrides: true,
      supportsVpn: false,
      values: { apiUrl: "https://100.71.218.115:8443", project: "rakazo" },
      savedSecrets: { clientCert: true, clientKey: true, serverCert: true },
    };
    machines.push(created);
    await route.fulfill({ json: { json: created } });
  });
  await page.route(/\/rpc\/computerMachines\/setDefault(\?|$)/, async (route) => {
    const body = route.request().postDataJSON() as { json: { machineId: string } };
    defaultMachineId = body.json.machineId;
    await route.fulfill({ json: listBody() });
  });
  await page.route(/\/rpc\/computer\/status(\?|$)/, (route) =>
    route.fulfill({
      json: {
        json: {
          computerId: "cmp-test-1",
          state: "running",
          homeRevision: "rev-1",
          host: {
            providerKind: botMachineId ? "incus" : "docker",
            locality: botMachineId ? "remote" : "local",
            hostAddress: botMachineId ? "100.71.218.115" : null,
            machineId: botMachineId ?? "env:docker",
            machineName: botMachineId ? "M4 LAN Incus" : "Local Docker",
            envPinned: false,
          },
        },
      },
    }),
  );
  await page.route(/\/rpc\/bots\/switchComputerMachine(\?|$)/, async (route) => {
    const body = route.request().postDataJSON() as { json: Record<string, unknown> };
    lastSwitchPayload = body.json;
    botMachineId = (body.json.machineId as string | null) ?? null;
    await route.fulfill({
      json: {
        json: {
          status: "switched",
          botId,
          computerId: "cmp-test-1",
          machineId: botMachineId,
          overrides: null,
          homeRevision: "rev-2",
          computerStatus: {
            computerId: "cmp-test-1",
            state: "running",
            homeRevision: "rev-2",
            host: {
              providerKind: "incus",
              locality: "remote",
              hostAddress: "100.71.218.115",
              machineId: botMachineId,
              machineName: "M4 LAN Incus",
              envPinned: false,
            },
          },
        },
      },
    });
  });

  await page.reload();
  const settings = await openUserSettings(page, "computer");
  const pool = settings.getByTestId("computer-machines");
  await expect(pool).toBeVisible();
  await expect(pool.getByTestId("computer-machine-env:docker")).toBeVisible();

  await pool.getByTestId("add-computer-machine").click();
  await page.getByRole("option", { name: "Incus" }).click();

  const form = settings.getByTestId("computer-machine-form");
  await expect(form).toBeVisible();
  await form.getByLabel("Name").fill("M4 LAN Incus");
  await form.getByLabel("API URL").fill("https://100.71.218.115:8443");
  await form
    .getByLabel("Client certificate")
    .fill("-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----");
  await form
    .getByLabel("Client private key")
    .fill("-----BEGIN PRIVATE KEY-----\nTEST\n-----END PRIVATE KEY-----");
  await form.getByLabel("Project").fill("rakazo");

  await form.getByRole("button", { name: "Test connection" }).click();
  await expect(form.getByText(/100\.71\.218\.115|Connected/i)).toBeVisible();
  await captureScreenshot(page, testInfo, "computer-machine-tested");

  await form.getByRole("button", { name: "Save machine" }).click();
  await expect(pool.getByTestId("computer-machine-machine-m4-incus")).toBeVisible();
  await captureScreenshot(page, testInfo, "computer-machine-pool-saved");

  await chooseOption(settings.getByTestId("default-computer-machine"), "M4 LAN Incus");
  await expect(
    pool.getByTestId("computer-machine-machine-m4-incus").getByText("Default"),
  ).toBeVisible();

  // Close settings overlay and switch a bot's machine in the side panel.
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();

  await openBotSettings(page);
  const botSettings = page.getByTestId("bot-settings");
  const machineSettings = botSettings.getByTestId("bot-machine-settings");
  await expect(machineSettings).toBeVisible();

  await chooseOption(
    machineSettings.getByTestId("bot-machine-select"),
    "M4 LAN Incus (100.71.218.115)",
  );
  const dialog = page.getByTestId("bot-machine-switch-dialog");
  await expect(dialog).toBeVisible();
  await captureScreenshot(page, testInfo, "bot-machine-switch-dialog");

  await dialog.getByRole("button", { name: "Switch & restart now" }).click();
  await expect(dialog).toBeHidden();
  expect(lastSwitchPayload).toMatchObject({
    botId,
    machineId: "machine-m4-incus",
    mode: "switch_now",
  });
});
