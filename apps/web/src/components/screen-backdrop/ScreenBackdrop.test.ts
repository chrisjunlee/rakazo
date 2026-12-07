import { describe, expect, it } from "vitest";
import { backdropEnergy } from "./ScreenBackdrop";

describe("backdropEnergy", () => {
  it("keeps a working bot's network lively even while its screen is still", () => {
    expect(backdropEnergy(true, 0)).toBeGreaterThan(0.5);
    expect(backdropEnergy(true, 30)).toBe(1);
  });

  it("leaves an idle bot's network near still, however busy its screen", () => {
    expect(backdropEnergy(false, 0)).toBe(0);
    expect(backdropEnergy(false, 30)).toBeLessThan(backdropEnergy(true, 0) / 4);
  });
});
