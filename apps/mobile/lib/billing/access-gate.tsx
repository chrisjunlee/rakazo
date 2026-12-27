import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useFocusEffect, useRouter } from "expo-router";
import type { ReactNode } from "react";
import { createContext, useCallback, useContext, useSyncExternalStore } from "react";
import { View } from "react-native";
import { LoadFailure } from "../../components/ui/load-failure";
import { LoadingIndicator } from "../../components/ui/loading-indicator";
import {
  currentSessionGeneration,
  settledSessionSnapshot,
  subscribeSessionGeneration,
} from "../api/session";
import { explicitSignInRoute } from "../auth/auth-routing";
import { hasSignedInBefore } from "../auth/returning-user";
import { queryClient, rpcQuery } from "../query/query";

export function useAppAccess() {
  useSyncExternalStore(subscribeSessionGeneration, currentSessionGeneration);
  const me = rpcQuery("me");
  const session = useQuery(
    {
      queryKey: [...me.queryKey, "access"],
      gcTime: 0,
      queryFn: async () => {
        const token = await settledSessionSnapshot();
        if (!token.ok) throw new Error("Session unavailable");
        if (!token.value) return (await hasSignedInBefore()) ? "sign-in" : "sign-up";
        return "allowed";
      },
    },
    queryClient,
  );
  if (session.isError) return { state: "error", retry: session.refetch } as const;
  if (!session.data) return { state: "loading" } as const;
  return { state: session.data } as const;
}

export const AppAccess = createContext<ReturnType<typeof useAppAccess>>({ state: "loading" });

export function AccessGate({ children, route }: { children: ReactNode; route: string }) {
  const access = useContext(AppAccess);
  const { t } = useLingui();
  const router = useRouter();
  const exempt = ["sign-in", "server", "pair", "invite", "(settings)", "new-organization"].includes(
    route,
  );
  useFocusEffect(
    useCallback(() => {
      if (exempt) return;
      if (access.state === "sign-in") router.replace(explicitSignInRoute);
      if (access.state === "sign-up") router.replace("/sign-in");
    }, [access.state, exempt, router]),
  );
  if (exempt || access.state === "allowed") return children;
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
      {access.state === "error" ? (
        <LoadFailure
          centered
          message={t`Could not load session`}
          actionLabel={t`Try again`}
          onRetry={() => void access.retry()}
        />
      ) : (
        <LoadingIndicator accessibilityLabel={t`Loading…`} />
      )}
    </View>
  );
}
