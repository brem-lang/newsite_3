import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { logAdminAction } from "@/lib/adminAudit";
import { ADMIN_STALE } from "./admin";
import { adminKeys } from "./keys";

/** Saved email designs (account emails and announcements), newest change first. */
export const emailTemplatesQuery = () =>
  queryOptions({
    queryKey: adminKeys.emailTemplates(),
    queryFn: async () => (await base44.entities.EmailTemplate.list("-updated_date", 500)) || [],
    staleTime: ADMIN_STALE,
  });

export const useEmailTemplates = () => useQuery(emailTemplatesQuery());

/** The columns staff may write (the database grants no others). */
const editable = ({ name, subject, preview_text, blocks, settings }) => ({
  name: name.trim(),
  subject,
  preview_text,
  blocks,
  settings,
});

/** Creates a design without an `id`, updates one that has it. Resolves to the saved row. */
export function useSaveEmailTemplate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (design) => {
      const values = editable(design);
      const row = design.id
        ? await base44.entities.EmailTemplate.update(design.id, values)
        : await base44.entities.EmailTemplate.create({ kind: "announcement", ...values });
      logAdminAction(design.id ? "email_design_updated" : "email_design_created", {
        targetType: "email_template", targetId: row.id, details: row.name,
      });
      return row;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: adminKeys.emailTemplates() }),
  });
}

export function useDeleteEmailTemplate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (design) => {
      await base44.entities.EmailTemplate.delete(design.id);
      logAdminAction("email_design_deleted", { targetType: "email_template", targetId: design.id, details: design.name });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: adminKeys.emailTemplates() }),
  });
}

/** How often the Sent list refreshes while something is going out (the job runs once a minute). */
const SENDING_POLL = 20_000;
const SCHEDULED_POLL = 60_000;

/** Announcements that were sent, are going out, or are scheduled. Newest first. */
export const emailCampaignsQuery = () =>
  queryOptions({
    queryKey: adminKeys.emailCampaigns(),
    queryFn: () => base44.entities.EmailCampaign.listFields(
      "id, name, subject, audience, auction_title, status, scheduled_at, started_at, created_date, total, sent, failed, skipped, last_error",
      "-created_date", 200,
    ),
    staleTime: ADMIN_STALE,
  });

export const useEmailCampaigns = () =>
  useQuery({
    ...emailCampaignsQuery(),
    refetchInterval: ({ state: { data } }) =>
      data?.some((c) => c.status === "sending") ? SENDING_POLL
        : data?.some((c) => c.status === "scheduled") ? SCHEDULED_POLL : false,
  });

async function emailAction(name, payload) {
  const res = await base44.functions.invoke(name, payload);
  if (res.data?.error) throw new Error(res.data.error);
  return res.data;
}

/** How many members an announcement would reach: { count, per_minute }. */
export function useEmailAudience({ audience, auctionId }) {
  return useQuery({
    queryKey: adminKeys.emailAudience(audience, auctionId),
    queryFn: () => emailAction("emailAudience", { audience, auction_id: auctionId }),
    enabled: audience !== "auction" || !!auctionId,
    staleTime: ADMIN_STALE,
    retry: false,
  });
}

/** Sends a saved announcement now, or at `scheduledAt` (ISO). `id` names the send, so a repeat is harmless. */
export function useSendCampaign() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, email, audience, auctionId, scheduledAt }) => {
      await emailAction("sendCampaign", {
        id, template_id: email.id, audience, auction_id: auctionId, scheduled_at: scheduledAt,
      });
      logAdminAction(scheduledAt ? "email_scheduled" : "email_sent", {
        targetType: "email_campaign", targetId: id, details: `${email.name} (${audience})`,
      });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: adminKeys.emailCampaigns() }),
  });
}

export function useCancelCampaign() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (campaign) => {
      await emailAction("cancelCampaign", { id: campaign.id });
      logAdminAction("email_cancelled", { targetType: "email_campaign", targetId: campaign.id, details: campaign.name });
    },
    // Also after a failure: it may have finished in the meantime.
    onSettled: () => qc.invalidateQueries({ queryKey: adminKeys.emailCampaigns() }),
  });
}

/** Emails the design as it is on screen to the signed-in staff member only. Resolves to the address. */
export function useSendTestEmail() {
  return useMutation({
    mutationFn: async ({ kind, key, subject, preview_text, blocks, settings }) => {
      const res = await base44.functions.invoke("sendTestEmail", {
        design: { kind, key, subject, preview_text, blocks, settings },
      });
      if (res.data?.error) throw new Error(res.data.error);
      return res.data?.to;
    },
  });
}
