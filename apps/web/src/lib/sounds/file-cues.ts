import { bestEffort } from "@rakazo/logging/best-effort";
import waitWood from "../../assets/sounds/wait-wood-01.m4a";
import warmStart from "../../assets/sounds/warm-start.m4a";

function playFile(src: string): void {
  const audio = new Audio(src);
  void bestEffort("play sound preview", audio.play());
}

/** The phone call-start file. Preview ignores mute. */
export function previewCallSound(): void {
  playFile(warmStart);
}

/** One waiting-sound unit. Preview ignores mute. */
export function previewWaitSound(): void {
  playFile(waitWood);
}
