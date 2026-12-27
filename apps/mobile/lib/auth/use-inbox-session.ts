import { useEffect, useState, useSyncExternalStore } from "react";
import {
  currentReadySessionGeneration,
  settledSessionToken,
  subscribeSessionGeneration,
} from "../api/session";
import { hasSignedInBefore, rememberSignedIn } from "./returning-user";

type InboxSession = {
  sessionLoaded: boolean;
  hasSession: boolean;
  returningUser: boolean;
};

const NO_SESSION: InboxSession = { sessionLoaded: false, hasSession: false, returningUser: false };

// An empty read from an older generation must not count once the token has been saved.
export function useInboxSession(): InboxSession {
  const sessionReady = useSyncExternalStore(
    subscribeSessionGeneration,
    currentReadySessionGeneration,
  );
  const [session, setSession] = useState<{
    ready: number;
    hasSession: boolean;
    returningUser: boolean;
  } | null>(null);

  useEffect(() => {
    const readyAtRead = sessionReady;
    let active = true;
    void Promise.all([settledSessionToken(), hasSignedInBefore()]).then(([token, before]) => {
      if (!active || currentReadySessionGeneration() !== readyAtRead) return;
      // Sessions saved before this mark existed are recorded on their first open.
      if (token) void rememberSignedIn();
      setSession({ ready: readyAtRead, hasSession: Boolean(token), returningUser: before });
    });
    return () => {
      active = false;
    };
  }, [sessionReady]);

  const current = session?.ready === sessionReady ? session : null;
  if (!current) return NO_SESSION;
  return {
    sessionLoaded: true,
    hasSession: current.hasSession,
    returningUser: current.returningUser,
  };
}
