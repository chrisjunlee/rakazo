import { bestEffort } from "@rakazo/logging";
import type { Hono } from "hono";
import { databaseProbe, healthRoutes } from "./http/health.js";
import { settleWithTimeout } from "./messaging/team-chat-startup.js";

export function mountAppHealthRoutes(
  app: Hono,
  prisma: Parameters<typeof databaseProbe>[0],
  describe: Parameters<typeof healthRoutes>[0],
) {
  app.route("/", healthRoutes(describe, databaseProbe(prisma)));
}

type AppShutdownDeps = {
  runDrain: { end: () => void };
  shutdown: AbortController;
  voiceNotes: { stop: () => void };
  runs?: { stop: () => Promise<void> };
  phoneCalls: { drain: () => Promise<void> };
  messagingRuntime?: { stopReceiving: () => Promise<void>; stop: () => Promise<void> };
  inFlight: { settled: () => Promise<unknown> };
  requestDrainMs: number;
  auth: { disposeOidcDiscovery: () => void };
  userDeviceHub?: { close: () => Promise<void> };
  oauthLogins: { abortAll: () => Promise<void> };
  stopReferralEmails?: () => Promise<void>;
  stopHomeRetention?: () => Promise<void>;
  stopOrganizationDeletions: () => Promise<void>;
  reconciler?: { stop: () => Promise<void> };
  oauthTokenUpgrade: Promise<unknown>;
  mcpArgsMove: Promise<void>;
  botEmail?: { drain?: () => Promise<void> };
  email?: { drain?: () => Promise<void> };
  closeFoundation: () => Promise<void>;
  createdPool?: { end: () => Promise<void> };
  ownedJobPool?: { end: () => Promise<void> };
  analytics?: { flush: () => Promise<void> };
  logger: { flush: (options: { timeoutMs: number }) => Promise<void> };
};

export function createAppStop(deps: AppShutdownDeps) {
  let stopped: Promise<void> | undefined;
  return (options: { letRunsFinish?: boolean; connectionsClosed?: Promise<void> } = {}) => {
    if (!options.letRunsFinish) deps.runDrain.end();
    stopped ??= (async () => {
      // Abort boot waits before draining jobs, so stop() never waits out waitForComputerReady,
      // and end run claims at once while ordinary requests still finish.
      deps.shutdown.abort();
      // Kills any ffmpeg a voice note is running; the next start's sweep resumes the note.
      deps.voiceNotes.stop();
      // Aborted runs and live phone calls hand themselves back while realtime is still open.
      const runsStopped = Promise.all([deps.runs?.stop(), deps.phoneCalls.drain()]);
      // The next release polls for chat messages now; replies from turns still running send.
      await deps.messagingRuntime?.stopReceiving();
      await options.connectionsClosed;
      // Handlers still running would otherwise query the pool after it ends.
      const requestsSettled = settleWithTimeout(deps.inFlight.settled(), deps.requestDrainMs);
      deps.auth.disposeOidcDiscovery();
      await deps.userDeviceHub?.close();
      await deps.oauthLogins.abortAll();
      await deps.stopReferralEmails?.();
      await deps.stopHomeRetention?.();
      await deps.stopOrganizationDeletions();
      await deps.reconciler?.stop();
      await deps.oauthTokenUpgrade;
      await deps.mcpArgsMove;
      await runsStopped;
      await deps.messagingRuntime?.stop();
      await requestsSettled;
      await deps.botEmail?.drain?.();
      await deps.email?.drain?.();
      await deps.closeFoundation();
      await bestEffort("close database pool", deps.createdPool?.end());
      await bestEffort("close job database pool", deps.ownedJobPool?.end());
      await deps.analytics?.flush();
      await deps.logger.flush({ timeoutMs: 2_000 });
    })();
    return stopped;
  };
}
