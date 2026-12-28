import { currentApiBase } from "../api/api";
import { usesCustomApiBase } from "../api/endpoint";

/** A server this build does not point at: the person runs the computer it talks to. */
export function selfHosted(): boolean {
  return usesCustomApiBase(currentApiBase());
}
