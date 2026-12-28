import { t } from "@lingui/core/macro";
import type { AppIcon } from "@rakazo/contracts";

export function appIconLabel(icon: AppIcon): string {
  switch (icon) {
    case "default":
      return t`RockHyraxo`;
    case "hyrax":
      return t`Hyrax`;
  }
}
