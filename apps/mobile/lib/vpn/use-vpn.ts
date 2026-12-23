import { useQuery } from "@tanstack/react-query";
import { queryClient, rpcQuery } from "../query/query";

export function useVpnOverview({
  enabled = true,
  refetchInterval = 15_000,
}: {
  enabled?: boolean;
  refetchInterval?: number | false;
} = {}) {
  return useQuery(
    {
      ...rpcQuery("computer/vpnState"),
      enabled,
      refetchInterval: enabled ? refetchInterval : false,
      retry: 1,
    },
    queryClient,
  );
}

export function invalidateVpnOverview(): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: rpcQuery("computer/vpnState").queryKey });
}
