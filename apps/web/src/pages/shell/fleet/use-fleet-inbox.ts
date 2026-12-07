import { useNow } from "@rakazo/chat-ui/hooks";
import { useCallback, useEffect, useRef, useState } from "react";
import { usePageVisible } from "../../../lib/use-page-visible";
import type { FleetInboxItem } from "./fleet-api";
import { fetchFleetInbox } from "./fleet-api";

const POLL_MS = 5_000;

/**
 * Shared live inbox hook so the FleetStatusTicker badge and ApprovalsInboxDrawer
 * share the same data without duplicating network polls.
 */
export function useFleetInbox({ enabled = true }: { enabled?: boolean }) {
  const visible = usePageVisible();
  const pollTick = useNow(enabled && visible ? POLL_MS : null);
  const [items, setItems] = useState<FleetInboxItem[]>([]);
  const [loading, setLoading] = useState(false);
  const controllerRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);

  const refresh = useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const seq = ++seqRef.current;
    setLoading(true);
    try {
      const next = await fetchFleetInbox(controller.signal);
      if (!controller.signal.aborted && seq === seqRef.current) {
        setItems(next);
      }
    } catch {
      // Preserve last known items if the endpoint is temporarily unreachable.
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled || !visible) {
      controllerRef.current?.abort();
      return;
    }
    void refresh();
  }, [enabled, visible, pollTick, refresh]);

  useEffect(() => () => controllerRef.current?.abort(), []);

  return { items, setItems, loading, refresh };
}
