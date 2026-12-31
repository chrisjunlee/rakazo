import type { HomeCacheOptions, LocalAgentHomeStore } from "@rakazo/adapters";
import {
  HOME_CACHE_SWEEP_INTERVAL_MS,
  RemoteDiskAgentHomeStore,
  sweepHomeCache,
  unwrapObjectAgentHomeStore,
} from "@rakazo/adapters";
import { settleWithTimeout } from "@rakazo/core";
import { getLogger } from "@rakazo/logging";
import { emailErrorLogger } from "../email/email.js";
import { startPeriodicSweep } from "../http/periodic-sweep.js";
import type { RouterContext } from "../routes/context.js";
import type { HomeRetentionDeps } from "./home-retention.js";
import { homeRetentionSweep } from "./home-retention.js";
import {
  BROWSER_PROFILE_SWEEP_INTERVAL_MS,
  sweepAllOrphanedBrowserProfiles,
} from "./shared-browser-sessions.js";

export function startHomeCleanup(
  home: LocalAgentHomeStore,
  options: HomeCacheOptions,
  retention?: Omit<HomeRetentionDeps, "remoteDiskHome" | "onError">,
  browserProfiles?: Pick<RouterContext["deps"], "prisma" | "sandbox" | "home" | "dataDir">,
) {
  const stopSweep = startPeriodicSweep(
    (signal) => sweepHomeCache(home, Date.now(), { ...options, signal }),
    (error) => getLogger().error("home cache cleanup", error),
    HOME_CACHE_SWEEP_INTERVAL_MS,
  );

  // A recursive removal already in progress cannot be cancelled.
  const stopHomeCache = () => settleWithTimeout(stopSweep(), 5000);

  const onBrowserProfileError = (error: unknown) =>
    getLogger().error("orphaned browser profile sweep failed", error);
  const stopBrowserProfiles = browserProfiles
    ? startPeriodicSweep(
        sweepAllOrphanedBrowserProfiles(browserProfiles, { onError: onBrowserProfileError }),
        onBrowserProfileError,
        BROWSER_PROFILE_SWEEP_INTERVAL_MS,
      )
    : undefined;
  const stopLocalSweeps = async () => {
    const [result] = await Promise.all([
      stopHomeCache(),
      stopBrowserProfiles ? settleWithTimeout(stopBrowserProfiles(), 5000) : undefined,
    ]);
    return result;
  };

  // Hosts without billing still clear local caches but keep every saved home.
  const remoteDiskHome = home instanceof RemoteDiskAgentHomeStore ? home : undefined;
  if (!retention || !(remoteDiskHome || unwrapObjectAgentHomeStore(home))) return stopLocalSweeps;

  const onError = emailErrorLogger("saved home retention failed");
  const stopRetention = startPeriodicSweep(
    homeRetentionSweep({ ...retention, remoteDiskHome, onError }),
    onError,
  );
  return async () => {
    const [result] = await Promise.all([stopLocalSweeps(), stopRetention()]);
    return result;
  };
}
