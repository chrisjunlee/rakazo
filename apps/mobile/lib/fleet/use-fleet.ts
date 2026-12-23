import type { FleetInboxResolveItem } from "@rakazo/contracts";
import { useMutation, useQuery } from "@tanstack/react-query";
import { queryClient } from "../query/query";
import { fetchFleetInbox, fetchFleetOverview, resolveFleetInboxItems } from "./fleet-api";

export const fleetKeys = {
  all: ["fleet"] as const,
  overview: (spaceId?: string) => ["fleet", "overview", spaceId ?? "all"] as const,
  inbox: (spaceId?: string) => ["fleet", "inbox", spaceId ?? "all"] as const,
};

export function useFleetOverview({
  enabled = true,
  spaceId,
  refetchInterval = 15_000,
}: {
  enabled?: boolean;
  spaceId?: string;
  refetchInterval?: number | false;
} = {}) {
  return useQuery(
    {
      queryKey: fleetKeys.overview(spaceId),
      queryFn: ({ signal }) => fetchFleetOverview({ spaceId, signal }),
      enabled,
      refetchInterval: enabled ? refetchInterval : false,
      retry: 1,
    },
    queryClient,
  );
}

export function useFleetInbox({
  enabled = true,
  spaceId,
  refetchInterval = 15_000,
}: {
  enabled?: boolean;
  spaceId?: string;
  refetchInterval?: number | false;
} = {}) {
  return useQuery(
    {
      queryKey: fleetKeys.inbox(spaceId),
      queryFn: ({ signal }) => fetchFleetInbox({ spaceId, signal }),
      enabled,
      refetchInterval: enabled ? refetchInterval : false,
      retry: 1,
    },
    queryClient,
  );
}

export function useResolveFleetInbox() {
  return useMutation(
    {
      mutationFn: (items: FleetInboxResolveItem[]) => resolveFleetInboxItems(items),
      onSuccess: () => {
        void queryClient.invalidateQueries({ queryKey: fleetKeys.all });
      },
    },
    queryClient,
  );
}
