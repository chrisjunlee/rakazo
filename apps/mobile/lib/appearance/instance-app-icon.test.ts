import * as SecureStore from "expo-secure-store";
import { beforeEach, describe, expect, it, vi } from "vitest";

let currentName: string | null = null;
const set = vi.fn(async (name: string | null) => {
  currentName = name;
});
vi.mock("expo-modules-core", () => ({
  requireOptionalNativeModule: () => ({
    supported: async () => true,
    current: async () => currentName,
    set,
  }),
}));

const { applyDeploymentAppIcon, chooseAppIcon, currentAppIcon, deploymentAppIcon, setAppIcon } =
  await import("./app-icon-device.js");

function answer(body: unknown, ok = true) {
  const fetchMock = vi.fn(async () => ({ ok, json: async () => body }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  currentName = null;
  set.mockClear();
  vi.unstubAllGlobals();
});

describe("the deployment's app icon", () => {
  it("wears the admin's saved icon before the address decides", async () => {
    const fetchMock = answer({ icon: "hyrax" });
    expect(await deploymentAppIcon("https://bot.example.test")).toBe("hyrax");
    expect(fetchMock).toHaveBeenCalledWith(
      "https://bot.example.test/api/deployment/app-icon",
      expect.anything(),
    );
    answer({ icon: null });
    const derived = await deploymentAppIcon("https://bot.example.test");
    answer({}, false);
    expect(await deploymentAppIcon("https://bot.example.test")).toBe(derived);
  });

  it("applies the deployment's icon once on a phone that has chosen none", async () => {
    answer({ icon: "hyrax" });
    await applyDeploymentAppIcon("https://bot.example.test");
    expect(await currentAppIcon()).toBe("hyrax");
    await applyDeploymentAppIcon("https://bot.example.test");
    expect(set).toHaveBeenCalledExactlyOnceWith("AppIcon-hyrax");
  });

  it("leaves a person's own pick alone after a deploy", async () => {
    answer({ icon: "hyrax" });
    await chooseAppIcon("headphones");
    await applyDeploymentAppIcon("https://bot.example.test");
    expect(await currentAppIcon()).toBe("headphones");
    expect(await SecureStore.getItemAsync("rakazo.app-icon-chosen")).toBe("headphones");
  });

  it("keeps the primary icon when the deployment wears the shipped one", async () => {
    answer({ icon: "default" });
    await setAppIcon("default");
    set.mockClear();
    await applyDeploymentAppIcon("https://bot.example.test");
    expect(set).not.toHaveBeenCalled();
  });
});
