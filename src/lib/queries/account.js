import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { base44, invalidateProfileCache } from "@/api/base44Client";
import { accountKeys } from "./keys";

/**
 * The signed-in profile as stored (watch list, verification, ...). AuthContext
 * holds the identity used for guards; this is the cache pages read when they
 * need fields that change while the session lasts.
 */
export const accountQueries = {
  me: () =>
    queryOptions({
      queryKey: accountKeys.me(),
      queryFn: () => base44.auth.me(),
      staleTime: 30_000,
    }),
};

export function useMe(enabled = true) {
  return useQuery({ ...accountQueries.me(), enabled });
}

/** Turns announcement emails on or off for the signed-in member. */
export function useSetMarketingEmails() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (on) => base44.auth.updateMe({ marketing_emails: on }),
    onSuccess: (me) => qc.setQueryData(accountKeys.me(), me),
  });
}

/** Turns announcement emails off with the token from an email's link. No sign-in needed. */
export function useUnsubscribe() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (token) => {
      const res = await base44.functions.invoke("unsubscribe", { token });
      if (res.data?.error) throw new Error(res.data.error);
      invalidateProfileCache();
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: accountKeys.me() }),
  });
}
