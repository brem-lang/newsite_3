import React from "react";
import { useRouterState } from "@tanstack/react-router";
import { Wrench } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import { useMaintenance } from "@/lib/queries/config";
import { cn } from "@/lib/utils";

/** The maintenance strip, or nothing while maintenance mode is off. */
export function MaintenanceBanner({ className }) {
  const { t, dir } = useI18n();
  const { on, message } = useMaintenance();
  if (!on) return null;
  return (
    <div role="status" dir={dir} className={cn("flex items-center justify-center gap-2 border-b border-warning/30 bg-warning/10 px-4 py-2.5 text-xs text-warning sm:text-sm", className)}>
      <Wrench className="h-4 w-4 shrink-0" aria-hidden="true" />
      <p className="min-w-0 [overflow-wrap:anywhere]">
        <span className="font-bold">{message || t.maintenance.message}</span> {t.maintenance.paused}
      </p>
    </div>
  );
}

// On phones these pages are a fixed shell that would cover the strip above the
// page, so they show it (or MaintenanceNotice) themselves.
// Their phone layouts stop at different widths (useIsMobileView; AuctionDetail).
const shellClass = (pathname) =>
  /^\/(auctions|wallet|account)\/?$/.test(pathname) ? "hidden md:flex"
    : /^\/auction\/[^/]+\/?$/.test(pathname) ? "hidden sm:flex" : undefined;

/** Extra top padding for a strip at the very top of a phone screen. */
export const BELOW_NOTCH = "pt-[calc(var(--safe-top)+0.625rem)]";

/** The strip above every customer page (never the admin area). */
export default function SiteMaintenanceBanner() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  if (/^\/admin(\/|$)/.test(pathname)) return null;
  return <MaintenanceBanner className={cn(BELOW_NOTCH, shellClass(pathname))} />;
}

/** Takes the place of Join and the bid panel in an auction during maintenance. */
export function MaintenanceNotice({ className }) {
  const { t } = useI18n();
  const { message } = useMaintenance();
  return (
    <div role="status" className={cn("flex items-start gap-2.5 rounded-xl border border-warning/30 bg-warning/10 p-4 text-sm text-warning", className)}>
      <Wrench className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0">
        <p className="font-bold">{t.maintenance.paused}</p>
        <p className="mt-0.5 text-xs opacity-90 [overflow-wrap:anywhere]">{message || t.maintenance.message} {t.maintenance.clock}</p>
      </div>
    </div>
  );
}
