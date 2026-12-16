import { useMutation, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { adminSection } from "./admin";
import { adminKeys, configKeys } from "./keys";

/** Admin → Settings: the global site_settings row, or null when there is none yet. */
export const siteSettingsQuery = () =>
  adminSection(
    adminKeys.settings(),
    async () => (await base44.entities.SiteSettings.filter({ key: "global" }))?.[0] || null,
  );

/** Saves only the fields in `values`, so nothing changed elsewhere is undone. */
export function useSaveSiteSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ row, values }) =>
      row
        ? base44.entities.SiteSettings.update(row.id, values)
        : base44.entities.SiteSettings.create({ key: "global", ...values }),
    onSuccess: (saved) => {
      qc.setQueryData(adminKeys.settings(), saved);
      qc.invalidateQueries({ queryKey: configKeys.settings() });
      qc.invalidateQueries({ queryKey: adminKeys.systemOverview() });
    },
  });
}
