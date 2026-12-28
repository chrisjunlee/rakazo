// @vitest-environment jsdom
import { appIconForHost } from "@rakazo/contracts";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createQueryRoot } from "../../lib/query/query-root.test-support";

const calls = vi.hoisted(() => ({ get: [] as string[], set: [] as (string | null)[] }));
vi.mock("@rakazo/ui-web", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@rakazo/ui-web")>()),
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@rakazo/i18n/app-icon", () => ({ appIconLabel: (icon: string) => icon }));
vi.mock("../../lib/query/rpc", () => ({
  rpc: {
    appIcon: {
      get: async () => {
        calls.get.push("get");
        return { saved: savedIcon() };
      },
      set: async ({ icon }: { icon: string | null }) => {
        calls.set.push(icon);
        return { saved: icon };
      },
    },
  },
  rpcForSpace: () => ({}),
  createSpaceRpc: () => ({}),
  selectedSpaceId: () => null,
}));

import { DeploymentAppIconSettings } from "./DeploymentAppIconSettings";

let saved: string | null = null;
function savedIcon() {
  return saved;
}

let root: ReturnType<typeof createQueryRoot>;
let container: HTMLDivElement;

beforeEach(() => {
  saved = null;
  calls.get.length = 0;
  calls.set.length = 0;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createQueryRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function pressed() {
  return container.querySelector("[aria-pressed=true]")?.getAttribute("aria-label");
}

it("names the icon an address derives while nobody has chosen one", async () => {
  await act(async () => root.render(<DeploymentAppIconSettings />));
  // jsdom's address, derived by the same rule the web server uses.
  await vi.waitFor(() => expect(container.textContent).toContain("install"));
  expect(container.textContent).toContain(appIconForHost(window.location.hostname));
  expect(container.querySelector("[aria-pressed=true]")).toBeNull();
});

it("saves the icon an admin picks for every new install", async () => {
  await act(async () => root.render(<DeploymentAppIconSettings />));
  await vi.waitFor(() => expect(calls.get).toHaveLength(1));

  // The picker stays disabled until the read lands, so a click before then is ignored.
  await vi.waitFor(() => {
    act(() => container.querySelector<HTMLButtonElement>("[aria-label=hyrax]")?.click());
    expect(calls.set).toEqual(["hyrax"]);
  });
  await vi.waitFor(() => expect(pressed()).toBe("hyrax"));
});
