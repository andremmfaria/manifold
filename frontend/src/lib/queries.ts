import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiClient } from "./api-client.js";

async function unwrap<T>(promise: Promise<{ data?: T; error?: unknown; response: Response }>) {
  const { data, error, response } = await promise;
  if (error) {
    const message =
      typeof error === "object" && error && "message" in error
        ? String((error as { message?: unknown }).message)
        : `Request failed (${response.status})`;
    throw new Error(message);
  }
  return data as T;
}

export function useInstanceSettings() {
  return useQuery({
    queryKey: ["instance-settings"],
    queryFn: () => unwrap(apiClient.GET("/settings/instance")),
  });
}

export function useMe() {
  return useQuery({
    queryKey: ["me"],
    queryFn: () => unwrap(apiClient.GET("/me")),
    retry: false,
  });
}

export function useBootstrap() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { name: string; email: string; password: string }) =>
      unwrap(apiClient.POST("/auth/bootstrap", { body })),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["instance-settings"] });
      void qc.invalidateQueries({ queryKey: ["me"] });
    },
  });
}

export function useLogin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { email: string; password: string; remember_me?: boolean }) =>
      unwrap(apiClient.POST("/auth/login", { body })),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["me"] });
    },
  });
}

export function useAcceptInvite() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ token, ...body }: { token: string; name: string; password: string }) =>
      unwrap(
        apiClient.POST("/auth/invites/{token}/accept", {
          params: { path: { token } },
          body,
        }),
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["me"] });
    },
  });
}

export function useLogout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => unwrap(apiClient.POST("/auth/logout")),
    onSuccess: () => {
      qc.setQueryData(["me"], undefined);
      void qc.invalidateQueries();
    },
  });
}

export function useConnections() {
  return useQuery({
    queryKey: ["connections"],
    queryFn: () => unwrap(apiClient.GET("/connections")),
  });
}

export function useCreateJsonImportConnection() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: {
      display_name: string;
      source: { kind: "file"; filename: string; content_base64: string };
    }) =>
      unwrap(
        apiClient.POST("/connections", {
          body: { provider: "json_import", ...body },
        }),
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["connections"] });
    },
  });
}

export function useSyncRuns(connectionId: string | undefined) {
  return useQuery({
    queryKey: ["sync-runs", connectionId],
    queryFn: () =>
      unwrap(
        apiClient.GET("/connections/{id}/sync-runs", {
          params: { path: { id: connectionId! } },
        }),
      ),
    enabled: !!connectionId,
    refetchInterval: (query) => {
      const runs = query.state.data;
      if (!runs || runs.length === 0) return 1000;
      return runs.some((r) => r.status === "ok" || r.status === "error") ? false : 1000;
    },
  });
}

export function useTransactions(filters: {
  account_id?: string;
  currency?: string;
  status?: "PENDING" | "SETTLED";
  date_from?: string;
  date_to?: string;
  q?: string;
}) {
  return useQuery({
    queryKey: ["transactions", filters],
    queryFn: () => unwrap(apiClient.GET("/transactions", { params: { query: filters } })),
  });
}

export function useAccounts() {
  return useQuery({
    queryKey: ["accounts"],
    queryFn: () => unwrap(apiClient.GET("/accounts")),
  });
}
