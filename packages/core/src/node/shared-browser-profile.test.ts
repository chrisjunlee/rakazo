import { describe, expect, it } from "vitest";
import { browserProfilePathForScreen } from "./desktop-runtime.js";
import {
  isSharedTeamScreenId,
  resolveBotScreenId,
  sharedTeamScreenId,
} from "./shared-browser-profile.js";

describe("shared Team Computer browser profile resolution", () => {
  const spaceId = "space-personal-1";

  it("shares one screenId and Chrome profile path across all default Team Computer bots", () => {
    const food00 = resolveBotScreenId({
      computerMode: "team",
      spaceId,
      botId: "bot-food00",
      browserProfileMode: null,
    });
    const food01 = resolveBotScreenId({
      computerMode: "team",
      spaceId,
      botId: "bot-food01",
      browserProfileMode: "shared",
    });
    const brandNewBot = resolveBotScreenId({
      computerMode: "team",
      spaceId,
      botId: "bot-new-999",
    });

    expect(food00).toBe(sharedTeamScreenId(spaceId));
    expect(food01).toBe(food00);
    expect(brandNewBot).toBe(food00);
    expect(isSharedTeamScreenId(food00)).toBe(true);
    expect(browserProfilePathForScreen(food00)).toBe(browserProfilePathForScreen(brandNewBot));
  });

  it("gives a Team Computer bot a unique Chrome instance and profile when browserProfileMode is isolated", () => {
    const shared = resolveBotScreenId({
      computerMode: "team",
      spaceId,
      botId: "bot-food00",
      browserProfileMode: "shared",
    });
    const isolated = resolveBotScreenId({
      computerMode: "team",
      spaceId,
      botId: "bot-spam-killer",
      browserProfileMode: "isolated",
    });

    expect(isolated).toBe("bot-spam-killer");
    expect(isSharedTeamScreenId(isolated)).toBe(false);
    expect(browserProfilePathForScreen(isolated)).not.toBe(browserProfilePathForScreen(shared));
  });

  it("always uses a dedicated profile on a Private Computer (separate VM/container), even if browserProfileMode is shared", () => {
    const privateDefault = resolveBotScreenId({
      computerMode: "private",
      spaceId,
      botId: "bot-private-1",
      browserProfileMode: null,
    });
    const privateSharedFlag = resolveBotScreenId({
      computerMode: "private",
      spaceId,
      botId: "bot-private-1",
      browserProfileMode: "shared",
    });

    expect(privateDefault).toBe("bot-private-1");
    expect(privateSharedFlag).toBe("bot-private-1");
    expect(isSharedTeamScreenId(privateDefault)).toBe(false);
  });

  it("isolates shared Team Computer browser profiles across different spaces", () => {
    const spaceA = resolveBotScreenId({
      computerMode: "team",
      spaceId: "space-a",
      botId: "bot-1",
    });
    const spaceB = resolveBotScreenId({
      computerMode: "team",
      spaceId: "space-b",
      botId: "bot-1",
    });
    expect(spaceA).not.toBe(spaceB);
    expect(browserProfilePathForScreen(spaceA)).not.toBe(browserProfilePathForScreen(spaceB));
  });
});
