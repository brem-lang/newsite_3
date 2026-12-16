import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { sendInApp } from "@/lib/messaging";
import { fetchAllRows } from "./admin";
import { adminKeys } from "./keys";

/**
 * Everyone a broadcast may reach: members whose identity is verified
 * (Admin → Verification). Staff and test seats are never included. Read in
 * full, past the API's row cap, so no verified member is missed.
 */
export const broadcastMembersQuery = () =>
  queryOptions({
    queryKey: adminKeys.broadcastMembers(),
    queryFn: async () => {
      const rows = await fetchAllRows("User", {
        fields: "id, full_name, email",
        where: { verification_status: "verified", account_type: "participant", is_test: false },
        sort: "id",
      });
      const label = (u) => u.full_name || u.email || "";
      return rows.sort((a, b) => label(a).localeCompare(label(b)));
    },
    staleTime: 30_000,
  });

export const useBroadcastMembers = () => useQuery(broadcastMembersQuery());

/**
 * Sends one in-app message to each recipient in turn (emails are sent from
 * Admin → Emails). The verified list is read again first, so someone who lost
 * verification while the page was open is skipped.
 * Resolves to { sent, failed }.
 */
export function useSendBroadcast() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ recipients, subject, body, onProgress }) => {
      const fresh = await qc.fetchQuery({ ...broadcastMembersQuery(), staleTime: 0 });
      const verified = new Set(fresh.map((u) => u.id));
      const targets = recipients.filter((u) => verified.has(u.id));
      let sent = 0;
      let failed = 0;
      for (const u of targets) {
        onProgress?.(sent + failed, targets.length);
        try {
          await sendInApp(u, subject, body, "announcement");
          sent++;
        } catch {
          failed++;
        }
      }
      return { sent, failed };
    },
    onSettled: () => qc.invalidateQueries({ queryKey: adminKeys.notificationsAll() }),
  });
}
