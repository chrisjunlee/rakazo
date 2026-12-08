export const VPN_FALLBACK_MAX = 10;

interface VpnFallbackCandidate {
  id: string;
  up: boolean;
}

interface VpnFallbackSelection {
  profileId: string;
  /** True when the chosen profile came from the computer's configured fallback priority list. */
  isConfiguredFallback: boolean;
}

/**
 * Deduplicates, strips the active primary profile, optionally filters to visible profile IDs,
 * and caps the fallback list to `VPN_FALLBACK_MAX`.
 */
export function normalizeFallbackProfiles(
  primary: string | null,
  fallbacks: readonly string[],
  validIds?: ReadonlySet<string>,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of fallbacks) {
    const id = raw.trim();
    if (!id || id === primary || seen.has(id)) continue;
    if (validIds && !validIds.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= VPN_FALLBACK_MAX) break;
  }
  return out;
}

/**
 * Picks the best healthy fallback VPN when `primary` stops working:
 * 1. First healthy profile in `configuredFallbacks` (respecting user priority order).
 * 2. Otherwise, first healthy profile in `availableProfiles` (marked `isConfiguredFallback: false`,
 *    suitable for an interactive permission prompt but NOT automatic silent switching).
 */
export function nextHealthyFallback(
  primary: string | null,
  configuredFallbacks: readonly string[],
  availableProfiles: readonly VpnFallbackCandidate[],
): VpnFallbackSelection | null {
  const byId = new Map(availableProfiles.map((profile) => [profile.id, profile]));
  for (const id of configuredFallbacks) {
    if (!id || id === primary) continue;
    const candidate = byId.get(id);
    if (candidate?.up) {
      return { profileId: candidate.id, isConfiguredFallback: true };
    }
  }
  for (const candidate of availableProfiles) {
    if (candidate.id === primary || !candidate.up) continue;
    return { profileId: candidate.id, isConfiguredFallback: false };
  }
  return null;
}

/** Moves a profile one step earlier (`up`) or later (`down`) in the fallback priority list. */
export function moveFallbackProfile(
  fallbacks: readonly string[],
  profileId: string,
  direction: "up" | "down",
): string[] {
  const index = fallbacks.indexOf(profileId);
  if (index === -1) return [...fallbacks];
  const target = direction === "up" ? index - 1 : index + 1;
  if (target < 0 || target >= fallbacks.length) return [...fallbacks];
  const next = [...fallbacks];
  const [item] = next.splice(index, 1);
  if (item !== undefined) next.splice(target, 0, item);
  return next;
}

/**
 * Updates the fallback list after promoting `nextPrimary` to primary: removes `nextPrimary`
 * from fallbacks and keeps `previousPrimary` at the end if it was set, so a recovered server
 * remains available as a backup without jumping ahead of higher-priority fallbacks.
 */
export function fallbackProfilesAfterSwitch(
  previousPrimary: string | null,
  nextPrimary: string,
  fallbacks: readonly string[],
): string[] {
  const remaining = fallbacks.filter((id) => id !== nextPrimary && id !== previousPrimary);
  if (previousPrimary && previousPrimary !== nextPrimary) {
    remaining.push(previousPrimary);
  }
  return normalizeFallbackProfiles(nextPrimary, remaining);
}
