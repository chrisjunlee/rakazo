import { describe, expect, it } from "vitest";
import { geoProfileForCountry, geoProfileForVpnServer } from "./vpn-geo.js";

describe("geoProfileForCountry", () => {
  it("resolves consistent timezone and Accept-Language for known VPN countries", () => {
    expect(geoProfileForCountry("de")).toEqual({
      countryCode: "DE",
      timezone: "Europe/Berlin",
      language: "de-DE",
      acceptLanguage: "de-DE,de;q=0.9,en-US;q=0.8,en;q=0.7",
    });
    expect(geoProfileForCountry("JP")).toEqual({
      countryCode: "JP",
      timezone: "Asia/Tokyo",
      language: "ja-JP",
      acceptLanguage: "ja-JP,ja;q=0.9,en-US;q=0.8",
    });
    expect(geoProfileForCountry("uk")?.countryCode).toBe("GB");
  });

  it("returns null for unknown, unset, or invalid country codes", () => {
    expect(geoProfileForCountry(null)).toBeNull();
    expect(geoProfileForCountry(undefined)).toBeNull();
    expect(geoProfileForCountry("UN")).toBeNull();
    expect(geoProfileForCountry("ZZ")).toBeNull();
    expect(geoProfileForCountry("Germany")).toBeNull();
  });
});

describe("geoProfileForVpnServer (city/region personas)", () => {
  it("resolves US, CA, AU, DE, JP city/region timezones from server labels", () => {
    expect(geoProfileForVpnServer({ countryCode: "US", serverLabel: "US-CA#759" })).toMatchObject({
      countryCode: "US",
      timezone: "America/Los_Angeles",
      language: "en-US",
      city: "Los Angeles",
    });
    expect(geoProfileForVpnServer({ countryCode: "US", serverLabel: "US-TX#104" })).toMatchObject({
      countryCode: "US",
      timezone: "America/Chicago",
      city: "Dallas",
    });
    expect(geoProfileForVpnServer({ countryCode: "US", serverLabel: "US-NY#42" })).toMatchObject({
      countryCode: "US",
      timezone: "America/New_York",
      city: "New York",
    });
    expect(geoProfileForVpnServer({ countryCode: "US", profileName: "wg-US-WA-19" })).toMatchObject(
      {
        countryCode: "US",
        timezone: "America/Los_Angeles",
        city: "Seattle",
      },
    );
    expect(geoProfileForVpnServer({ countryCode: "CA", serverLabel: "CA-BC#12" })).toMatchObject({
      countryCode: "CA",
      timezone: "America/Vancouver",
      city: "Vancouver",
    });
    expect(geoProfileForVpnServer({ countryCode: "CA", serverLabel: "CA-QC#9" })).toMatchObject({
      countryCode: "CA",
      timezone: "America/Toronto",
      language: "fr-CA",
      city: "Montreal",
    });
    expect(geoProfileForVpnServer({ countryCode: "AU", serverLabel: "AU-MEL#3" })).toMatchObject({
      countryCode: "AU",
      timezone: "Australia/Melbourne",
      city: "Melbourne",
    });
    expect(geoProfileForVpnServer({ countryCode: "DE", serverLabel: "DE-FRA#88" })).toMatchObject({
      countryCode: "DE",
      timezone: "Europe/Berlin",
      city: "Frankfurt",
    });
    expect(geoProfileForVpnServer({ countryCode: "JP", serverLabel: "JP-TYO#11" })).toMatchObject({
      countryCode: "JP",
      timezone: "Asia/Tokyo",
      city: "Tokyo",
    });
  });

  it("falls back to country defaults when no city/region code matches", () => {
    expect(geoProfileForVpnServer({ countryCode: "SG", serverLabel: "SG#155" })).toEqual({
      countryCode: "SG",
      timezone: "Asia/Singapore",
      language: "en-SG",
      acceptLanguage: "en-SG,en;q=0.9,zh-SG;q=0.8",
    });
  });
});
