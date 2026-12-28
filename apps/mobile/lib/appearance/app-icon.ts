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
  sunglasses: require("../../assets/app-icons/sunglasses.png"),
  headphones: require("../../assets/app-icons/headphones.png"),
  beanie: require("../../assets/app-icons/beanie.png"),
  cap: require("../../assets/app-icons/cap.png"),
  tie: require("../../assets/app-icons/tie.png"),
  "bow-tie": require("../../assets/app-icons/bow-tie.png"),
  scarf: require("../../assets/app-icons/scarf.png"),
  flower: require("../../assets/app-icons/flower.png"),
  sprout: require("../../assets/app-icons/sprout.png"),
  feet: require("../../assets/app-icons/feet.png"),
  hyrax: require("../../assets/app-icons/hyrax.png"),
};
