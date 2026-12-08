import { describe, expect, it } from "vitest";
import {
  fallbackProfilesAfterSwitch,
  moveFallbackProfile,
  nextHealthyFallback,
  normalizeFallbackProfiles,
} from "./vpn-fallback.js";

describe("vpn fallback helpers", () => {
  it("normalizes fallbacks by deduping, stripping primary, and filtering valid IDs", () => {
    expect(
      normalizeFallbackProfiles(
        "jp",
        ["jp", "sg", "tw", "sg", "gone", "us"],
        new Set(["jp", "sg", "tw", "us"]),
      ),
    ).toEqual(["sg", "tw", "us"]);
  });

  it("picks the first healthy configured fallback before falling back to any healthy profile", () => {
    const profiles = [
      { id: "jp", up: false },
      { id: "tw", up: false },
      { id: "sg", up: true },
      { id: "us", up: true },
    ];
    expect(nextHealthyFallback("jp", ["tw", "us", "sg"], profiles)).toEqual({
      profileId: "us",
      isConfiguredFallback: true,
    });
    expect(nextHealthyFallback("jp", ["tw"], profiles)).toEqual({
      profileId: "sg",
      isConfiguredFallback: false,
    });
    expect(
      nextHealthyFallback(
        "jp",
        ["tw"],
        [
          { id: "jp", up: false },
          { id: "tw", up: false },
        ],
      ),
    ).toBeNull();
  });

  it("moves fallback priority entries safely within bounds", () => {
    expect(moveFallbackProfile(["sg", "tw", "us"], "tw", "up")).toEqual(["tw", "sg", "us"]);
    expect(moveFallbackProfile(["sg", "tw", "us"], "tw", "down")).toEqual(["sg", "us", "tw"]);
    expect(moveFallbackProfile(["sg", "tw", "us"], "sg", "up")).toEqual(["sg", "tw", "us"]);
    expect(moveFallbackProfile(["sg", "tw", "us"], "us", "down")).toEqual(["sg", "tw", "us"]);
  });

  it("demotes the failed primary to the end when promoting a fallback", () => {
    expect(fallbackProfilesAfterSwitch("jp", "sg", ["sg", "tw", "us"])).toEqual(["tw", "us", "jp"]);
  });
});
