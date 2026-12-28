import type { AppIcon } from "@rakazo/contracts";
import type { ImageSourcePropType } from "react-native";

export {
  appIconRead,
  applyDeploymentAppIcon,
  chooseAppIcon,
  currentAppIcon,
  deploymentAppIcon,
  setAppIcon,
} from "./app-icon-device";

export const APP_ICON_IMAGES: Record<AppIcon, ImageSourcePropType> = {
  default: require("../../assets/app-icons/default.png"),
  hyrax: require("../../assets/app-icons/hyrax.png"),
};
