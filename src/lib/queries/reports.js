import { useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { logAdminAction } from "@/lib/adminAudit";
import { adminPageQuery, adminSection } from "./admin";
import { adminKeys } from "./keys";

export const REPORT_STATUSES = ["open", "resolved", "dismissed"];
export const REPORT_TYPES = ["auction", "user", "bid", "other"];
export const REPORT_SEARCH = ["target_title", "target_id", "reporter_name", "reason"];

export const reportFilters = ({ status = "all", type = "all", term = "" } = {}) => ({
  sort: "-created_date",
  where: { ...(status !== "all" && { status }), ...(type !== "all" && { target_type: type }) },
  ...(term && { search: { columns: REPORT_SEARCH, term } }),
});

export const reportPageQuery = (params) =>
  adminPageQuery("Report", adminKeys.reportsPage(params), params);

/** Status button counts, one exact count each. */
export const reportCountsQuery = () =>
  adminSection(adminKeys.reportsCounts(), async () => {
    const R = base44.entities.Report;
    const [all, ...each] = await Promise.all([
      R.count(),
      ...REPORT_STATUSES.map((status) => R.count({ where: { status } })),
    ]);
    return { all, ...Object.fromEntries(REPORT_STATUSES.map((status, i) => [status, each[i]])) };
  });

const audit = (action, id, details) =>
  logAdminAction(action, { targetType: "Report", targetId: id, details });

/** Adds a report, or changes the one whose `id` is given. */
export function useSaveReport() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, ...values }) => {
      if (id) {
        await base44.entities.Report.update(id, values);
        audit("Report.update", id, values.status || values.target_title);
        return;
      }
      // The database only accepts a report that names its author.
      const me = await base44.adminAuth.me();
      const row = await base44.entities.Report.create({ ...values, created_by: me.id });
      audit("Report.create", row?.id, values.target_title);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: adminKeys.reportsAll() }),
  });
}

export function useDeleteReport() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (report) => {
      await base44.entities.Report.delete(report.id);
      audit("Report.delete", report.id, report.target_title);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: adminKeys.reportsAll() }),
  });
}
