import React from "react";
import { toast } from "sonner";
import { useSetMaintenance } from "@/lib/queries/system";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { Switch } from "@/components/ui/switch";

/**
 * Turns maintenance mode on (after a confirm) or off, straight away.
 * `settings` is the site_settings row (null = none yet); `ready` is false
 * until it was read, because only then is it known whether to update or
 * create it.
 */
export default function MaintenanceSwitch({ settings, ready = true, labelledBy }) {
  const { t } = useI18n();
  const s = t.admin.settings;
  const save = useSetMaintenance();
  const confirm = useConfirm();
  const on = !!settings?.maintenance_mode;

  const toggle = async (next) => {
    if (next && !(await confirm({ title: `${s.maintenanceTurnOn}: ${s.maintenance}?`, description: s.maintenanceConfirm, confirmLabel: s.maintenanceTurnOn }))) return;
    save.mutate({ settings, on: next }, {
      onSuccess: () => toast.success(`${s.maintenance}: ${next ? s.on : s.off}`),
      onError: (e) => toast.error(e.message),
    });
  };

  return (
    <div className="flex items-center gap-3">
      <span className={cn("text-xs font-semibold", on ? "text-warning" : "text-muted-foreground")}>{on ? s.on : s.off}</span>
      <Switch checked={on} onCheckedChange={toggle} disabled={!ready || save.isPending} aria-labelledby={labelledBy} />
    </div>
  );
}
