import { expect, test } from "@playwright/test";
import { completeOnboarding, openBotSettings, rpc, signup } from "../helpers/helpers";

test("open bot settings follow composer model changes and keep them on save", async ({ page }) => {
  const stamp = Date.now();
  await signup(page, `panel-sync-${stamp}@rakazo.test`, "password12", "Panel Sync");
  await completeOnboarding(page);
  await page.goto("/app");
  await page.waitForURL(/\/app\/[^/]+$/);
  const botId = new URL(page.url()).pathname.split("/").at(-1)!;

  await rpc(page, "models/connect", {
    provider: "openai",
    apiKey: "test-key-not-a-real-secret",
    label: "Test",
    modelId: "gpt-6-sol",
  });
  await rpc(page, "bots/update", {
    botId,
    modelProvider: "openai",
    modelId: "gpt-6-sol",
  });
  await rpc(page, "preferences/update", {
    chatPreferences: { composerModelPicker: true },
  });
  // A message pins bot.updatedAt to newestMessageAt in the bot list query.
  await rpc(page, "threads/send", { botId, text: "hello" });

  await page.goto(`/app/${botId}`);
  const composerPicker = page.getByTestId("composer-bar").getByRole("button", { name: /^Model/ });
  await expect(composerPicker).toBeVisible();
  await expect(composerPicker).toContainText("GPT-6 Sol");

  await openBotSettings(page);
  const settings = page.getByTestId("bot-settings");
  const modelLabel = settings.locator(
    '[data-testid="bot-profile-header"] [data-testid="bot-model-label"]',
  );
  const settingsModelButton = settings.getByRole("button", { name: /^Model/ });
  await expect(modelLabel).toContainText("GPT-6 Sol");
  await expect(settingsModelButton).toContainText("GPT-6 Sol");

  // Switch model from the bottom composer picker while the side panel stays open.
  const modelUpdateDone = page.waitForResponse(
    (response) =>
      response.url().includes("/rpc/bots/update") &&
      response.request().method() === "POST" &&
      response.ok(),
  );
  await composerPicker.click();
  const lunaOption = page.getByRole("option", { name: /GPT-6 Luna/i }).first();
  if (!(await lunaOption.isVisible().catch(() => false))) {
    const showMore = page.getByRole("option", { name: "Show more" });
    if (await showMore.isVisible().catch(() => false)) {
      await showMore.click();
    }
  }
  await expect(lunaOption).toBeVisible();
  await lunaOption.click();
  await modelUpdateDone;

  // Open side panel must update immediately without closing/reopening.
  await expect(composerPicker).toContainText("GPT-6 Luna");
  await expect(modelLabel).toContainText("GPT-6 Luna");
  await expect(settingsModelButton).toContainText("GPT-6 Luna");

  // Toggle Notifications in the open panel and verify a sparse PATCH payload.
  const notifySwitch = settings.getByRole("switch", { name: "Notifications", exact: true });
  await expect(notifySwitch).toBeChecked();
  const notifyRequestPromise = page.waitForRequest(
    (request) => request.url().includes("/rpc/bots/update") && request.method() === "POST",
  );
  await notifySwitch.click();
  const notifyRequest = await notifyRequestPromise;
  const payload = (notifyRequest.postDataJSON() as { json: Record<string, unknown> }).json;
  expect(payload.botId).toBe(botId);
  expect(payload.notifyOnFinish).toBe(false);
  for (const field of [
    "modelId",
    "modelProvider",
    "modelCredentialId",
    "thinkingLevel",
    "computerMode",
    "autoSpeak",
    "voiceId",
  ]) {
    expect(payload).not.toHaveProperty(field);
  }

  // Both composer picker and side panel keep the new model.
  await expect(composerPicker).toContainText("GPT-6 Luna");
  await expect(modelLabel).toContainText("GPT-6 Luna");
  await expect(settingsModelButton).toContainText("GPT-6 Luna");

  // Reloading keeps both the new model and the toggled Notifications state.
  await page.reload();
  await openBotSettings(page);
  await expect(composerPicker).toContainText("GPT-6 Luna");
  await expect(modelLabel).toContainText("GPT-6 Luna");
  await expect(settingsModelButton).toContainText("GPT-6 Luna");
  await expect(notifySwitch).not.toBeChecked();
});
