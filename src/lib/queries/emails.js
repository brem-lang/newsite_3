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
