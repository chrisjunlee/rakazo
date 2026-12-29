import { expect, it } from "vitest";
import { settingsNavSectionIds } from "./settings-nav";

it("places Sounds immediately after Voice", () => {
  const ids = settingsNavSectionIds(
    {
      messaging: true,
      wallet: true,
      computer: true,
      vpn: true,
      billing: true,
      updates: true,
      labs: true,
    },
    { live: true },
  );
  expect(ids.indexOf("sounds")).toBe(ids.indexOf("voice") + 1);
  expect(ids).toContain("accounts");
});
