import { DEFAULT_PREFERENCES, type Preferences } from "@hb/shared/preferences";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError, setCsrfToken, unwrap } from "./api.ts";

export function useMe() {
  return useQuery({
    queryKey: ["me"],
    queryFn: async () => {
      const me = await unwrap(api.auth.me.get());
      setCsrfToken(me.csrfToken);
      return me;
    },
    retry: (count, err) => !(err instanceof ApiError && err.status === 401) && count < 2,
    staleTime: 60_000,
  });
}

export function usePreferences(enabled: boolean) {
  return useQuery({
    queryKey: ["preferences"],
    queryFn: () => unwrap(api.preferences.get()),
    enabled,
    staleTime: Infinity,
  });
}

export function useSavePreferences() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: Partial<Preferences>) => {
      const current = qc.getQueryData<Preferences>(["preferences"]) ?? DEFAULT_PREFERENCES;
      return unwrap(api.preferences.put({ ...current, ...patch }));
    },
    onSuccess: (prefs) => qc.setQueryData(["preferences"], prefs),
  });
}
