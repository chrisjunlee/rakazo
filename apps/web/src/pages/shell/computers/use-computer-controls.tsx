import { Trans, useLingui } from "@lingui/react/macro";
import { useTimeout } from "@rakazo/chat-ui/hooks";
import type {
  Bot,
  ComputerReleaseReason,
  ComputerStatus,
  Me,
  Run,
  ThreadSnapshot,
} from "@rakazo/contracts";
import { COMPUTER_BUSY_ERROR, isComputerAllowanceUsed } from "@rakazo/contracts";
import {
  COMPUTER_CONTROL_HEARTBEAT_MS,
  COMPUTER_HEARTBEAT_MS,
  errorCode,
  isRetryableError,
  newClientId,
} from "@rakazo/core";
import { bestEffort } from "@rakazo/logging/best-effort";
import { Button, Spinner } from "@rakazo/ui-web";
import type { RefObject } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ComputerMaintenanceActions } from "../../../components/computers/ComputerMaintenanceActions";
import { ComputerRestartButton } from "../../../components/computers/ComputerRestartButton";
import { computersAreUnavailable } from "../../../components/computers/ComputersUnavailableHint";
import { runsOnUserMachine } from "../../../lib/computers/computer-sandbox";
import { bootComputerOnce, embeddableScreenUrl } from "../../../lib/computers/computer-screen";
import type { createSpaceRpc } from "../../../lib/query/rpc";
import {
  computerBusyWithRun,
  screenMissing,
  userHoldsComputerControl,
} from "../../../lib/query/thread-events";
import { errorText } from "../../../lib/query/user-error";
import { useEventListener } from "../../../lib/use-event-listener";
import type { Panel } from "../right-panel-state";
import { hasOpenDismissOverlay, isComposingKey } from "../shell-shortcuts";
import { resolveOwnedComputerScreen } from "./computer-view";
import type { ComputerState } from "./use-computer";

function cachedComputerTarget(
  botId: string,
  live: { computer: ComputerStatus | null; screenUrl: string | null; screenBotId?: string },
  cached: { computer: ComputerStatus | null; screenUrl: string | null } | undefined,
) {
  if (live.computer?.botId === botId) {
    return {
      computer: live.computer,
      screenUrl:
        live.screenBotId === undefined || live.screenBotId === botId ? live.screenUrl : null,
    };
  }
  return {
    computer: cached?.computer?.botId === botId ? cached.computer : null,
    screenUrl: cached?.screenUrl ?? null,
  };
}

/** Booting, opening, taking over and releasing the computer, and what its views show. */
export function useComputerControls({
  rpc,
  state,
  panel,
  active,
  docked = false,
  bots,
  botsRef,
  activeBotId,
  activeGroupId,
  runStatus,
  sandboxProvider,
  refreshThread,
  refreshGroupThread,
  onUpgrade,
  onSendError,
}: {
  rpc: ReturnType<typeof createSpaceRpc>;
  state: ComputerState;
  panel: Panel;
  active: Bot | undefined;
  docked?: boolean;
  bots: Bot[];
  botsRef: RefObject<Bot[]>;
  activeBotId: RefObject<string | undefined>;
  activeGroupId: RefObject<string | undefined>;
  runStatus: Run["status"] | undefined;
  sandboxProvider: Me["sandboxProvider"] | undefined;
  refreshThread: (
    botId: string,
    signal?: AbortSignal,
    options?: { readScreen?: boolean },
  ) => Promise<ThreadSnapshot>;
  refreshGroupThread: (groupId: string) => Promise<ThreadSnapshot>;
  onUpgrade: () => void;
  onSendError: (message: string) => void;
}) {
  const { t } = useLingui();
  const {
    computer,
    commitComputer,
    computerCacheRef,
    cacheComputerFor,
    setBootingBotId,
    booting,
    bootsInFlight,
    screenUrl,
    screenBotId,
    setScreenUrl,
    screenUrlLoadedBotId,
    setScreenUrlLoadedBotId,
    computerOpen,
    setComputerOpen,
    computerBotId,
    setComputerBotId,
    computerOpenRef,
    computerBotIdRef,
    computerRef,
    inputLease,
    computerError,
    setComputerError,
    computerErrorFromScreen,
    setComputerErrorFromScreen,
    screenLoadError,
    setScreenLoadError,
    screenAwaitsRetry,
    resetScreenReconnect,
    restartComputerScreen,
    computerVisible,
    refreshComputerScreen,
    refreshOwnControlScreen,
    ownControlLease,
    expectOwnAnswer,
    expectOwnControlEvent,
    forgetOwnControlEvent,
  } = state;
  // A new object holds the hint for another four seconds; null lets it go.
  const [recoveryHold, setRecoveryHold] = useState<object | null>(null);
  const showComputerRecoveryHint =
    computersAreUnavailable(sandboxProvider) || recoveryHold !== null;
  const releaseComputerRecovery = useCallback(() => setRecoveryHold(null), []);
  const holdComputerRecovery = useCallback(() => setRecoveryHold({}), []);
  useTimeout(releaseComputerRecovery, recoveryHold ? 4000 : null, recoveryHold);
  useEffect(() => {
    // The recovery hint shows in the bot panel; leaving it lets the hint go.
    if (panel !== "settings") releaseComputerRecovery();
  }, [panel, releaseComputerRecovery]);
  const effectiveOverlayBotId =
    active?.id && (!computerOpen || computerBotId === active.id) ? active.id : computerBotId;
  const computerBot =
    (effectiveOverlayBotId ? bots.find((bot) => bot.id === effectiveOverlayBotId) : undefined) ??
    active;
  useEffect(() => {
    setScreenLoadError(null);
  }, [computerBot?.id, screenUrl]);
  const computerBoot = useRef<{ botId: string } | null>(null);
  const [refusedBootBotId, setRefusedBootBotId] = useState<string | null>(null);
  const controlRequests = useRef(new Set<string>());
  const [takingControlBotIds, setTakingControlBotIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  // A restart owns the next screen read; skip the panel read its cleared URL would start once.
  const skippedPanelScreenRead = useRef<string | null>(null);

  async function bootComputer({
    botId: targetBotId,
    takeControl,
    force = false,
  }: {
    botId: string;
    takeControl: boolean;
    force?: boolean;
  }) {
    if (takeControl && controlRequests.current.has(targetBotId)) return;
    if (takeControl) {
      controlRequests.current.add(targetBotId);
      setTakingControlBotIds((prev) => {
        if (prev.has(targetBotId)) return prev;
        const next = new Set(prev);
        next.add(targetBotId);
        return next;
      });
    }
    setScreenUrlLoadedBotId(null);
    screenAwaitsRetry.current = false;
    const boot = { botId: targetBotId };
    computerBoot.current = boot;
    const stillThisBoot = () => computerBoot.current === boot;
    const stillThisBot = () =>
      computerBotIdRef.current === targetBotId || activeBotId.current === targetBotId;
    const { computer: targetComputer, screenUrl: targetScreen } = cachedComputerTarget(
      targetBotId,
      { computer, screenUrl, screenBotId },
      computerCacheRef.current.get(targetBotId),
    );
    const needsBoot = force || targetComputer?.state !== "running" || !targetScreen;
    if (needsBoot) setBootingBotId(targetBotId);
    setComputerError(null);
    setComputerErrorFromScreen(false);
    setRefusedBootBotId(null);
    let starting = needsBoot;
    try {
      if (needsBoot) {
        const status = await bootComputerOnce(bootsInFlight.current, targetBotId, () =>
          rpc.computer.boot({ botId: targetBotId }),
        );
        if (!stillThisBoot() || !stillThisBot()) return;
        if (status) {
          commitComputer(status);
          cacheComputerFor(targetBotId, { computer: status });
        }
        if (!takeControl) setBootingBotId(null);
      }
      starting = false;
      if (takeControl) {
        expectOwnControlEvent(targetBotId, "computer.takeover.granted");
        const { leaseId } = await rpc.computer
          .takeover({ botId: targetBotId })
          .catch(async (error) => {
            await forgetOwnControlEvent(targetBotId);
            throw error;
          });
        expectOwnControlEvent(targetBotId, "computer.takeover.granted", leaseId);
        if (!stillThisBoot() || !stillThisBot()) return;
      }
      await (takeControl
        ? refreshAfterControlChange(targetBotId)
        : refreshComputerFor(targetBotId));
    } catch (error) {
      if (!stillThisBoot() || !stillThisBot()) return;
      if (starting && errorCode(error) === COMPUTER_BUSY_ERROR) {
        // Another run holds it: the fresh status names the bot instead of a failed boot.
        await bestEffort("read busy computer status", refreshComputerFor(targetBotId, false));
        if (!stillThisBoot() || !stillThisBot()) return;
        if (computerRef.current?.busyBotName) {
          setRefusedBootBotId(targetBotId);
          throw error;
        }
      }
      setComputerError(
        errorText(error, takeControl ? t`Could not take control` : t`Computer failed to boot`),
      );
      setComputerErrorFromScreen(false);
      throw error;
    } finally {
      if (takeControl) {
        controlRequests.current.delete(targetBotId);
        setTakingControlBotIds((prev) => {
          if (!prev.has(targetBotId)) return prev;
          const next = new Set(prev);
          next.delete(targetBotId);
          return next;
        });
      }
      if (stillThisBoot()) setBootingBotId(null);
    }
  }

  /**
   * After this tab's own take or release, the one screen read starts beside the
   * thread refresh, so a failed refresh still shows the new screen and the live event reads none.
   */
  async function refreshAfterControlChange(targetBotId: string) {
    const shown = activeBotId.current === targetBotId || computerBotIdRef.current === targetBotId;
    const screen = shown ? refreshOwnControlScreen(targetBotId).catch(() => null) : undefined;
    await refreshComputerFor(targetBotId, false).catch(() => undefined);
    await screen;
  }

  async function refreshComputerFor(targetBotId: string, readScreen = true) {
    if (activeBotId.current === targetBotId) {
      await refreshThread(targetBotId, undefined, { readScreen });
      return;
    }
    if (computerBotIdRef.current !== targetBotId) return;
    const status = await rpc.computer.status({ botId: targetBotId });
    if (computerBotIdRef.current !== targetBotId) return;
    commitComputer(status);
    cacheComputerFor(targetBotId, { computer: status });
    if (readScreen) await refreshComputerScreen(targetBotId);
  }

  const [cleaningUpDisk, setCleaningUpDisk] = useState(false);
  function dismissDiskWarning(targetBotId: string) {
    const current = computerRef.current;
    if (current?.botId === targetBotId) commitComputer({ ...current, diskFullPercent: undefined });
    const cached = computerCacheRef.current.get(targetBotId)?.computer;
    if (cached)
      cacheComputerFor(targetBotId, { computer: { ...cached, diskFullPercent: undefined } });
    return bestEffort(
      "dismiss computer disk warning",
      rpc.computer.dismissDiskWarning({ botId: targetBotId }),
    );
  }
  /** Asks the bot to free up its computer's disk, then lets the warning go. */
  function cleanUpDisk(targetBotId: string) {
    setCleaningUpDisk(true);
    void rpc.threads
      .send({
        botId: targetBotId,
        clientNonce: newClientId(),
        text: t`Your computer's disk is nearly full. Free up space by removing build output and caches you no longer need.`,
      })
      .then(async () => {
        // The refresh must read the dismissal, or it would paint the warning again.
        await dismissDiskWarning(targetBotId);
        void refreshThread(targetBotId);
      })
      .catch((error: unknown) => onSendError(errorText(error)))
      .finally(() => setCleaningUpDisk(false));
  }

  useEffect(() => {
    wakeRequest.current = null;
    setComputerOpen(false);
    setComputerError(null);
    setComputerErrorFromScreen(false);
    setComputerBotId(active?.id);
  }, [active?.id]);

  // Showing the bot panel reads a running computer's screen; it never wakes one.
  const panelScreenBotId =
    panel === "settings" && !computerOpen && computer?.state === "running" && !screenUrl
      ? computer.botId
      : undefined;
  useEffect(() => {
    const skipped = skippedPanelScreenRead.current;
    if (!skipped) return;
    if (
      screenUrl ||
      panel !== "settings" ||
      computerOpen ||
      computer?.botId !== skipped ||
      computer?.state !== "running" ||
      activeBotId.current !== skipped
    ) {
      skippedPanelScreenRead.current = null;
    }
  }, [screenUrl, panel, computerOpen, computer?.botId, computer?.state, active?.id]);
  useEffect(() => {
    if (!panelScreenBotId || activeBotId.current !== panelScreenBotId) return;
    if (screenAwaitsRetry.current) return;
    if (skippedPanelScreenRead.current === panelScreenBotId) {
      skippedPanelScreenRead.current = null;
      return;
    }
    void refreshComputerScreen(panelScreenBotId).catch(() => undefined);
  }, [panelScreenBotId]);

  useEffect(() => {
    if (!computer?.busyBotName) {
      setComputerError(null);
      setComputerErrorFromScreen(false);
      setRefusedBootBotId(null);
    }
  }, [computer?.busyBotName]);

  // The bot whose computer was asked to wake in place and has not started yet.
  const wakeRequest = useRef<string | null>(null);
  const previousPanel = useRef(panel);
  useEffect(() => {
    // Closing the bot panel drops its pending wake.
    if (previousPanel.current === "settings" && panel !== "settings") wakeRequest.current = null;
    previousPanel.current = panel;
  }, [panel]);

  // Opening or waking the computer while its bot was running was refused as busy; boot it once
  // the run ends, or the screen is left on a stopped computer the user already asked to start.
  const computerBlockedByRun = computerBusyWithRun(computer, runStatus);
  useEffect(() => {
    if (computerBlockedByRun) return;
    const botId = computer?.botId;
    const woken = wakeRequest.current === botId;
    if (!botId || (!computerOpenRef.current && !woken)) return;
    if (computerBotIdRef.current !== botId || activeBotId.current !== botId) return;
    if (computer.state !== "stopped" && computer.state !== "suspended") return;
    wakeRequest.current = null;
    void bootComputer({
      botId,
      takeControl: false,
      force: true,
    }).catch(() => undefined);
  }, [computerBlockedByRun]);

  useEventListener(computerOpen ? document : null, "keydown", (event) => {
    if (
      event.key !== "Escape" ||
      event.repeat ||
      event.defaultPrevented ||
      isComposingKey(event) ||
      hasOpenDismissOverlay(document)
    ) {
      return;
    }
    event.preventDefault();
    setComputerOpen(false);
  });

  const hasControl = userHoldsComputerControl(computer, computerBot?.id);
  // Local change (BondBot, 2026-11-23): control taken from an in-place view (the docked screen or
  // the side panel preview), which never opens the full window. It keeps the same check-ins and
  // hand-back as the window does, and releases when that in-place view closes.
  const [dockedControlBotId, setDockedControlBotId] = useState<string | null>(null);
  const panelOpen = panel === "settings";
  useEffect(() => {
    if (!docked && !panelOpen) setDockedControlBotId(null);
  }, [docked, panelOpen]);
  const dockedControl = Boolean(
    (docked || panelOpen) && hasControl && dockedControlBotId === computerBot?.id,
  );
  useEffect(() => {
    const heartbeatBotId = computerBot?.id ?? active?.id;
    if ((!computerOpen && !dockedControl) || !heartbeatBotId || computer?.state !== "running")
      return;
    // Only a visible page checks in: a forgotten tab neither keeps the computer awake nor holds
    // control, which lapses about a minute and a half after it was hidden.
    const ping = () => {
      if (document.visibilityState !== "visible") return;
      const lease = inputLease.current;
      inputLease.current = undefined;
      const activity =
        hasControl && lease && lease === computerRef.current?.controlLeaseId
          ? { controlLeaseId: lease, userInput: true }
          : {};
      void rpc.computer.heartbeat({ botId: heartbeatBotId, ...activity }).catch((error) => {
        if (!isRetryableError(error)) window.clearInterval(timer);
      });
    };
    const timer = window.setInterval(
      ping,
      hasControl ? COMPUTER_CONTROL_HEARTBEAT_MS : COMPUTER_HEARTBEAT_MS,
    );
    ping();
    // Coming back checks in at once, so a short visit elsewhere keeps control.
    document.addEventListener("visibilitychange", ping);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", ping);
    };
  }, [
    computerOpen,
    dockedControl,
    computerBot?.id,
    active?.id,
    computer?.state,
    hasControl,
    computerRef,
    inputLease,
  ]);

  // Control ends with the screen: closing it, switching chats, or leaving the page hands it back.
  // The server tells the holder their lease, from Take control or teaching alike; the hand back
  // names it, so a late one from an old page never ends newer control.
  const heldBotId = hasControl && (computerOpen || dockedControl) ? computerBot?.id : undefined;
  const heldLeaseId = heldBotId ? computer?.controlLeaseId : undefined;
  const handBack = (botId: string, leaseId: string) =>
    void rpc.computer
      .release({ botId, leaseId }, { context: { keepalive: true } })
      .catch(() => undefined);
  useEventListener(heldBotId && heldLeaseId ? window : null, "pagehide", () => {
    if (heldBotId && heldLeaseId) handBack(heldBotId, heldLeaseId);
  });
  useEffect(() => {
    if (!heldBotId || !heldLeaseId) return;
    return () => handBack(heldBotId, heldLeaseId);
  }, [heldBotId, heldLeaseId]);

  // A control event says the screen is held but not by whom; the status read says, and gives the
  // holder their lease. The event, or this tab's own take, already reads the screen.
  const controlBotNeedsRead =
    computer?.controlHolder === "user" && !computer.controlledByOther && !computer.controlLeaseId
      ? computer.botId
      : undefined;
  useEffect(() => {
    if (!controlBotNeedsRead || (!computerOpen && !dockedControl)) return;
    void refreshComputerFor(controlBotNeedsRead, false).catch(() => undefined);
  }, [controlBotNeedsRead, computerOpen, dockedControl]);

  /** Open the computer view. Only an explicit Take control asks for the lease. */
  async function openComputer(botId?: string, takeControl = false, inPlace = false) {
    const id = botId ?? active?.id;
    if (!id) return false;
    const bot = botsRef.current.find((candidate) => candidate.id === id);
    if (!bot) return false;
    computerBotIdRef.current = id;
    setComputerBotId(id);
    const { computer: targetComputer, screenUrl: targetScreen } = cachedComputerTarget(
      id,
      { computer, screenUrl, screenBotId },
      computerCacheRef.current.get(id),
    );
    if (computer?.botId !== id) {
      setScreenUrlLoadedBotId(null);
      commitComputer(targetComputer);
      setScreenUrl(targetScreen, id);
    }
    // Reopening during a boot shows it; a second boot would be refused as busy.
    const bootInFlight = bootsInFlight.current.has(id) || targetComputer?.state === "booting";
    // The docked screen wakes the computer where it is, without opening the full window.
    if (!inPlace) {
      setComputerOpen(true);
      computerOpenRef.current = true;
      computerVisible.current = true;
    }
    if (bootInFlight && !takeControl) {
      // An external boot may have finished since this snapshot was cached.
      if (!bootsInFlight.current.has(id)) await refreshComputerFor(id).catch(() => undefined);
      return true;
    }
    const needsTakeover = takeControl && !userHoldsComputerControl(targetComputer, id);
    // A wake refused while the bot runs is retried when the run ends, as for the open window.
    if (inPlace && !takeControl) wakeRequest.current = id;
    try {
      await bootComputer({
        botId: id,
        takeControl: needsTakeover,
        force: targetComputer?.state !== "running",
      });
      if (wakeRequest.current === id) wakeRequest.current = null;
      return true;
    } catch {
      // computerError already set in bootComputer
      return false;
    }
  }
  const openComputerRef = useRef(openComputer);
  openComputerRef.current = openComputer;
  const onOpenComputer = useCallback((botId?: string, takeControl?: boolean) => {
    void openComputerRef.current(botId, takeControl);
  }, []);

  /**
   * Local change (BondBot, 2026-11-21): one press brings the docked screen back in place. A computer
   * that is not running boots; a running one reconnects its screen. Never opens the full window.
   */
  async function refreshDockedComputer() {
    const id = active?.id;
    if (!id) return;
    const current = computerRef.current;
    if (current?.botId !== id || current.state !== "running") {
      await openComputer(id, false, true);
      return;
    }
    setScreenLoadError(null);
    setScreenUrlLoadedBotId(null);
    screenAwaitsRetry.current = false;
    resetScreenReconnect();
    setComputerError(null);
    setComputerErrorFromScreen(false);
    await bestEffort("refresh the computer screen", refreshComputerScreen(id));
  }

  /** Local change: one tap on the docked screen takes control of it, without opening the window. */
  async function takeDockedControl() {
    const id = active?.id;
    if (!id) return false;
    return takeInPlaceControl(id);
  }

  /** Takes control of `botId` directly inside its inline preview or docked view. */
  async function takeInPlaceControl(botId: string) {
    setDockedControlBotId(botId);
    const ok = await openComputer(botId, true, true);
    if (!ok) setDockedControlBotId(null);
    return ok;
  }

  async function releaseComputer(reason?: ComputerReleaseReason) {
    const botId = computerBotIdRef.current ?? activeBotId.current;
    if (!botId) return;
    setDockedControlBotId(null);
    // Hand back and I'm done end whatever control this person holds on the bot's screen. Nothing
    // changes here until the server answers; the screen then follows its state.
    try {
      const leaseId = computerRef.current?.controlLeaseId ?? ownControlLease(botId);
      if (leaseId) expectOwnControlEvent(botId, "computer.takeover.released", leaseId);
      if (reason !== undefined) expectOwnAnswer(botId);
      await rpc.computer.release({ botId, reason }).catch(async (error) => {
        await forgetOwnControlEvent(botId);
        throw error;
      });
      if (computerBotIdRef.current !== botId && activeBotId.current !== botId) return;
      await refreshAfterControlChange(botId).catch(() => undefined);
      const groupId = activeGroupId.current;
      if (groupId) {
        await refreshGroupThread(groupId).catch(() => undefined);
      }
    } catch {
      if (computerBotIdRef.current !== botId && activeBotId.current !== botId) return;
      setComputerError(t`Could not continue`);
      setComputerErrorFromScreen(false);
    }
  }

  /** Answers a needs-you card from the chat; a failure is the card's to show. */
  async function answerTakeover(
    botId: string,
    runId: string | undefined,
    reason: ComputerReleaseReason,
  ) {
    const leaseId =
      computerRef.current?.botId === botId
        ? (computerRef.current.controlLeaseId ?? ownControlLease(botId))
        : ownControlLease(botId);
    if (leaseId) expectOwnControlEvent(botId, "computer.takeover.released", leaseId);
    expectOwnAnswer(botId);
    await rpc.computer.release({ botId, runId, reason }).catch(async (error) => {
      await forgetOwnControlEvent(botId);
      throw error;
    });
    const groupId = activeGroupId.current;
    await Promise.all([
      computerBotIdRef.current === botId || activeBotId.current === botId
        ? refreshAfterControlChange(botId).catch(() => undefined)
        : undefined,
      // A group card may belong to a bot that is neither open nor active.
      groupId ? refreshGroupThread(groupId).catch(() => undefined) : undefined,
    ]);
  }
  const answerTakeoverRef = useRef(answerTakeover);
  answerTakeoverRef.current = answerTakeover;
  const onReleaseComputer = useCallback(
    (botId: string, runId: string | undefined, reason: ComputerReleaseReason) =>
      answerTakeoverRef.current(botId, runId, reason),
    [],
  );

  // Status and screen only ever describe the bot being drawn.
  const { computer: ownedComputer, embeddedScreenUrl } = computerBot?.id
    ? resolveOwnedComputerScreen(computerBot.id, computer, embeddableScreenUrl(screenUrl))
    : { computer, embeddedScreenUrl: embeddableScreenUrl(screenUrl) };
  const running = ownedComputer?.state === "running";
  const frameError = running && !booting ? screenLoadError : null;
  const hideScreenReadError =
    computerErrorFromScreen && (!running || booting || Boolean(embeddedScreenUrl));
  const screenFailure =
    Boolean(frameError) ||
    Boolean(computerError && !hideScreenReadError && computerErrorFromScreen) ||
    screenMissing({
      state: ownedComputer?.state,
      runsOnUserMachine: runsOnUserMachine(ownedComputer),
      booting,
      screenUrlLoaded: Boolean(computerBot?.id && screenUrlLoadedBotId === computerBot.id),
      embeddedUrl: embeddedScreenUrl,
    });
  const computerFailure =
    computerError && !hideScreenReadError
      ? computerError
      : (frameError ??
        (screenFailure
          ? t`Screen not connected`
          : !booting && ownedComputer?.state === "error"
            ? t`Computer failed to boot`
            : null));
  // Retrying cannot help once the hours are spent; only a plan change can.
  const allowanceUsed =
    ownedComputer?.state !== "running" && isComputerAllowanceUsed(computerFailure);
  // A docked screen that lost its connection while the phone was asleep reconnects by itself when
  // the app returns, the network comes back, or on a short backoff, instead of waiting for Retry.
  // Only a RUNNING computer is retried; a stopped one is never woken.
  const autoReconnectBotId = computerBot?.id;
  const autoReconnectWanted =
    Boolean(computerFailure) && !allowanceUsed && ownedComputer?.state === "running";
  // Counts across the error clearing and returning on each attempt, so a dead server cannot loop;
  // the app coming back to the foreground or the network returning starts it over.
  const autoReconnectAttempts = useRef({ botId: autoReconnectBotId, count: 0 });
  if (autoReconnectAttempts.current.botId !== autoReconnectBotId) {
    autoReconnectAttempts.current = { botId: autoReconnectBotId, count: 0 };
  }
  const [autoReconnectTick, setAutoReconnectTick] = useState(0);
  const retryDockedComputer = () => {
    if (document.visibilityState !== "visible" || !docked) return;
    bestEffort("computer.autoReconnect", refreshDockedComputer());
  };
  const autoReconnectDelay =
    autoReconnectWanted && autoReconnectBotId && autoReconnectAttempts.current.count < 5
      ? 2_000 * 2 ** autoReconnectAttempts.current.count
      : null;
  useTimeout(
    () => {
      autoReconnectAttempts.current.count += 1;
      setAutoReconnectTick((tick) => tick + 1);
      retryDockedComputer();
    },
    autoReconnectDelay,
    `${autoReconnectBotId ?? ""}:${autoReconnectTick}`,
  );
  const resumeAutoReconnect = () => {
    if (!autoReconnectWanted || !autoReconnectBotId || document.visibilityState !== "visible") {
      return;
    }
    autoReconnectAttempts.current.count = 0;
    setAutoReconnectTick((tick) => tick + 1);
    retryDockedComputer();
  };
  useEventListener(
    autoReconnectWanted && autoReconnectBotId ? document : null,
    "visibilitychange",
    resumeAutoReconnect,
  );
  useEventListener(
    autoReconnectWanted && autoReconnectBotId ? window : null,
    "online",
    resumeAutoReconnect,
  );
  useEventListener(
    autoReconnectWanted && autoReconnectBotId ? window : null,
    "pageshow",
    resumeAutoReconnect,
  );
  const busyBotName =
    !running && refusedBootBotId === ownedComputer?.botId ? ownedComputer?.busyBotName : null;
  // A force restart replaces the machine, so the screen starts over like an explicit reconnect.
  // This bot's boot still in flight is superseded: its late failure must not mask the new screen.
  const afterComputerRestart = async () => {
    if (!computerBot) return;
    const targetShown =
      computerBotIdRef.current === computerBot.id &&
      (!computerRef.current || computerRef.current.botId === computerBot.id);
    if (!targetShown) {
      // Drop the restarted bot's cached screen even while another bot is shown.
      restartComputerScreen(computerBot.id);
      await refreshComputerFor(computerBot.id);
      return;
    }
    skippedPanelScreenRead.current = computerBot.id;
    if (computerBoot.current?.botId === computerBot.id) computerBoot.current = null;
    setBootingBotId((current) => (current === computerBot.id ? null : current));
    setComputerError(null);
    setComputerErrorFromScreen(false);
    setScreenLoadError(null);
    setScreenUrlLoadedBotId((current) => (current === computerBot.id ? null : current));
    restartComputerScreen(computerBot.id);
    screenAwaitsRetry.current = false;
    resetScreenReconnect();
    await refreshComputerFor(computerBot.id);
  };
  const computerScreenError = computerFailure ? (
    <div role="alert" className="flex flex-col items-center gap-3 px-6 text-center text-body">
      <p className={screenFailure ? "text-muted-foreground" : "text-destructive"}>
        {computerFailure}
      </p>
      <div className="flex items-center gap-1">
        {allowanceUsed ? (
          <Button variant="outline" size="sm" onClick={onUpgrade}>
            <Trans>Upgrade</Trans>
          </Button>
        ) : (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              if (!computerBot) return;
              setScreenLoadError(null);
              setScreenUrlLoadedBotId(null);
              // An explicit retry clears any error and starts the screen's reconnects over;
              // background screen reads clear only their own error.
              screenAwaitsRetry.current = false;
              resetScreenReconnect();
              // A paused guest with a mounted disk can still report running without a screen.
              if (ownedComputer?.state === "running" && screenUrl) {
                setComputerError(null);
                setComputerErrorFromScreen(false);
                void refreshComputerScreen(computerBot.id);
              } else
                void bootComputer({
                  botId: computerBot.id,
                  takeControl: false,
                  force: true,
                }).catch(() => undefined);
            }}
          >
            {ownedComputer?.state === "running" ? (
              <Trans>Reconnect</Trans>
            ) : (
              <Trans>Restart computer</Trans>
            )}
          </Button>
        )}
        {computerBot &&
        // A screen that will not load on a running computer offers Recover, never a Reset that
        // wipes unsaved work; a failed computer offers whichever repair it has.
        ((screenFailure && ownedComputer?.state === "running" && ownedComputer.canUpdate) ||
          (ownedComputer?.state === "error" && !allowanceUsed)) ? (
          <ComputerMaintenanceActions
            onRestarted={afterComputerRestart}
            botId={computerBot.id}
            computer={ownedComputer}
            onChanged={async () => {
              await refreshComputerFor(computerBot.id);
            }}
          />
        ) : computerBot && ownedComputer && !allowanceUsed ? (
          <ComputerRestartButton
            variant="menu"
            botId={computerBot.id}
            computer={ownedComputer}
            onChanged={afterComputerRestart}
          />
        ) : null}
      </div>
    </div>
  ) : busyBotName ? (
    <p role="status" className="px-6 text-center text-body text-muted-foreground">
      {t`${busyBotName} is using it`}
    </p>
  ) : null;
  // Booting shows inline with the screen's own Close; leaving it lets the boot finish.
  const computerBooting =
    booting || ownedComputer?.state === "booting" ? (
      <span className="flex flex-col items-center gap-3">
        <Spinner aria-hidden className="size-5 motion-reduce:animate-none" />
        {t`Booting live desktop…`}
        {computerBot && computer ? (
          <ComputerRestartButton
            botId={computerBot.id}
            computer={computer}
            onChanged={afterComputerRestart}
          />
        ) : null}
      </span>
    ) : null;
  const computerPreviewScreen =
    !computerOpen &&
    !runsOnUserMachine(ownedComputer) &&
    ownedComputer?.state === "running" &&
    Boolean(embeddedScreenUrl) &&
    !computerScreenError;
  const showingRecoveryHint =
    !computerOpen &&
    !runsOnUserMachine(computer) &&
    !computerPreviewScreen &&
    !computerScreenError &&
    showComputerRecoveryHint;
  const takingControl = Boolean(computerBot?.id && takingControlBotIds.has(computerBot.id));
  /** The screen as both the bot panel and the full-screen computer show it. */
  const screenProps = {
    computer,
    booting,
    takingControl,
    embeddedScreenUrl,
    screenBotId,
    screenFrameKey: state.screenFrameKey,
    heldScreen: state.heldScreen,
    screenFrameRef: state.setScreenFrame,
    computerScreenError,
    computerBooting,
    onComputerRestarted: afterComputerRestart,
  };
  /** The bot panel's computer for `bot`, apart from settings and recovery, which the shell owns. */
  function panelProps(bot: Bot) {
    return {
      ...screenProps,
      bot,
      computerOpen,
      hasControl: hasControl && computerBot?.id === bot.id,
      takingControl: takingControlBotIds.has(bot.id),
      embeddedScreenUrl: panel === "settings" ? embeddedScreenUrl : null,
      showingRecoveryHint,
      showComputerRecoveryHint,
      onRecoveryDismissed: releaseComputerRecovery,
      onWake: () => void refreshDockedComputer(),
      onOpen: () => void openComputer(),
      onTakeControl: () => void takeInPlaceControl(bot.id),
      onRelease: () => void releaseComputer(),
      cleaningUpDisk,
      onCleanUpDisk: () => cleanUpDisk(bot.id),
      onDismissDiskWarning: () => void dismissDiskWarning(bot.id),
    };
  }

  return {
    computerBot,
    openComputer,
    refreshDockedComputer,
    takeDockedControl,
    onOpenComputer,
    onReleaseComputer,
    releaseComputer,
    refreshComputerFor,
    holdComputerRecovery,
    releaseComputerRecovery,
    showComputerRecoveryHint,
    showingRecoveryHint,
    embeddedScreenUrl,
    hasControl,
    takingControl,
    computerScreenError,
    computerBooting,
    screenProps,
    panelProps,
  };
}
