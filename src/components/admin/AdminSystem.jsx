import React from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity, AlertTriangle, ArrowRight, CheckCircle2, Database, Gavel, History, LifeBuoy, Loader2, Mail, PackageCheck,
  Radio, RefreshCw, Server, Timer, Users, Wallet, Wrench, XCircle,
} from "lucide-react";
import { systemEventsQuery, useStaffCan, warmAdmin } from "@/lib/queries/admin";
import { adminKeys } from "@/lib/queries/keys";
import { systemOverviewQuery, useSystemChecks, useSystemOverview } from "@/lib/queries/system";
import { describeEvent } from "@/lib/lifecycleEvents";
import { useI18n } from "@/lib/i18n";
import { useNow } from "@/lib/useNow";
import TelegramAlertsCard from "@/components/admin/TelegramAlertsCard";
import MaintenanceSwitch from "@/components/admin/MaintenanceSwitch";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const NONE = [];

const TOTALS = [
  { id: "auctions", icon: Gavel, label: "Auctions" },
  { id: "bids", icon: Activity, label: "Bids" },
  { id: "users", icon: Users, label: "Users" },
  { id: "transactions", icon: Wallet, label: "Transactions" },
  { id: "fulfilment", icon: PackageCheck, label: "Fulfilment" },
  { id: "support", icon: LifeBuoy, label: "Support tickets" },
];

const CHECKS = [
  { id: "database", icon: Database, name: "Database", about: "Stores members, auctions and payments" },
  { id: "server", icon: Server, name: "Server actions", about: "Joining, bidding, payments and refunds" },
  { id: "realtime", icon: Radio, name: "Live updates", about: "New bids and prices without a page refresh" },
  { id: "auctions", icon: Timer, name: "Auction timer", about: "Starts and ends auctions on time" },
  // Campaigns are only readable with this permission; without it the check would always look fine.
  { id: "emails", icon: Mail, name: "Announcement emails", about: "Emails sent from the Emails page", needs: "messaging.send" },
];

const STATES = {
  ok: { label: "Working", badge: "bg-success/15 text-success" },
  warn: { label: "Needs attention", badge: "bg-warning/15 text-warning" },
  down: { label: "Problem", badge: "bg-destructive/15 text-destructive" },
  paused: { label: "Paused", badge: "bg-warning/15 text-warning" },
  off: { label: "Not set up", badge: "bg-secondary text-muted-foreground" },
};
const CHECKING = { label: "Checking", badge: "bg-secondary text-muted-foreground" };

/** Route loader: totals and events. The checks run on the page, so a server that hangs doesn't keep it from opening. */
export const prefetch = (qc) => warmAdmin(qc, systemOverviewQuery(), systemEventsQuery());

export default function AdminSystem() {
  const can = useStaffCan();
  const checks = CHECKS.filter((c) => !c.needs || can(c.needs));
  const { results, checking, checkedAt } = useSystemChecks(checks.map((c) => c.id));
  const { data: overview } = useSystemOverview();

  return (
    <div className="admin-fit flex flex-col gap-4">
      <Summary checks={checks} results={results} checking={checking} checkedAt={checkedAt} />

      <div className="grid shrink-0 grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
        {TOTALS.map(({ id, icon: Icon, label }) => (
          <div key={id} className="rounded-2xl border border-border bg-card px-4 py-3">
            <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> <span className="truncate">{label}</span>
            </p>
            <p className="mt-1 font-heading text-xl font-bold tabular-nums">{overview?.counts[id]?.toLocaleString("en-US") ?? "—"}</p>
          </div>
        ))}
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-4 lg:flex-row">
        <div className="flex min-w-0 flex-col gap-4 lg:flex-[3] lg:overflow-y-auto">
          <section aria-labelledby="system-checks" className="shrink-0 overflow-hidden rounded-2xl border border-border bg-card">
            <h2 id="system-checks" className="border-b border-border px-4 py-3 text-sm font-semibold">Health checks</h2>
            <ul className="divide-y divide-border">
              {checks.map((check, i) => <CheckRow key={check.id} check={check} result={results[i]} />)}
            </ul>
          </section>
          <Maintenance overview={overview} />
          {can("system.manage") ? <TelegramAlertsCard settings={overview?.settings} /> : null}
        </div>
        <Events />
      </div>
    </div>
  );
}

function Summary({ checks, results, checking, checkedAt }) {
  const qc = useQueryClient();
  const now = useNow();
  const bad = checks.filter((_, i) => results[i]?.state === "down" || results[i]?.state === "warn");
  const pending = results.some((r) => !r);
  const down = results.some((r) => r?.state === "down");

  const view = bad.length
    ? { icon: down ? XCircle : AlertTriangle, title: `Needs attention: ${bad.map((c) => c.name).join(", ")}`, tone: down ? "border-destructive/30 bg-destructive/5 text-destructive" : "border-warning/30 bg-warning/5 text-warning" }
    : pending
      ? { icon: Loader2, title: "Checking the system…", tone: "border-border bg-card text-muted-foreground", spin: true }
      : { icon: CheckCircle2, title: "Everything is working", tone: "border-success/30 bg-success/5 text-success" };
  const Icon = view.icon;

  const recheck = () => {
    qc.invalidateQueries({ queryKey: adminKeys.system() });
    qc.invalidateQueries({ queryKey: adminKeys.systemEvents() });
  };

  return (
    <div className={cn("flex shrink-0 flex-wrap items-center gap-3 rounded-2xl border px-4 py-3", view.tone)}>
      <Icon className={cn("h-6 w-6 shrink-0", view.spin && "animate-spin")} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p role="status" className="font-heading text-base font-semibold">{view.title}</p>
        <p className="text-xs text-muted-foreground">
          {checkedAt > 0 && `Checked ${ago(now - checkedAt)}. `}Checks again every minute.
        </p>
      </div>
      <Button size="sm" variant="outline" onClick={recheck} disabled={checking} className="gap-1.5 px-4 text-xs text-foreground">
        <RefreshCw className={cn("h-3.5 w-3.5", checking && "animate-spin")} aria-hidden="true" /> Check now
      </Button>
    </div>
  );
}

const ago = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s ago` : `${Math.floor(s / 60)} min ago`;
};

function CheckRow({ check, result }) {
  const { icon: Icon, name, about } = check;
  const state = result ? STATES[result.state] : CHECKING;
  return (
    <li className="flex items-center gap-3 px-4 py-2.5">
      <span className={cn("grid h-9 w-9 shrink-0 place-items-center rounded-lg", state.badge)}><Icon className="h-4 w-4" aria-hidden="true" /></span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">
          {name} <span className="block text-xs font-normal text-muted-foreground sm:ms-1 sm:inline">{about}</span>
        </p>
        {result && <p className={cn("mt-0.5 text-xs", ["ok", "off", "paused"].includes(result.state) ? "text-muted-foreground" : "font-medium text-foreground")}>{result.detail}</p>}
      </div>
      <span className={cn("shrink-0 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold", state.badge)}>{state.label}</span>
    </li>
  );
}

function Maintenance({ overview }) {
  const { t } = useI18n();
  const s = t.admin.settings;
  const on = !!overview?.settings?.maintenance_mode;

  return (
    <section className={cn("flex shrink-0 flex-wrap items-center gap-3 rounded-2xl border px-4 py-3", on ? "border-warning/30 bg-warning/5" : "border-border bg-card")}>
      <span className={cn("grid h-9 w-9 shrink-0 place-items-center rounded-lg", on ? "bg-warning/15 text-warning" : "bg-secondary text-muted-foreground")}>
        <Wrench className="h-4 w-4" aria-hidden="true" />
      </span>
      <div className="min-w-0 flex-1">
        <h2 id="system-maintenance" className="text-sm font-medium">{s.maintenance}</h2>
        <p className="text-xs text-muted-foreground">{s.maintenanceHint}</p>
        <Link to="/admin/$section" params={{ section: "settings" }} className="mt-0.5 inline-block text-xs font-medium text-accent hover:underline">Edit message in Settings</Link>
      </div>
      <MaintenanceSwitch settings={overview?.settings} ready={!!overview} labelledBy="system-maintenance" />
    </section>
  );
}

/** What the system did by itself. New entries arrive live through the header bell (AdminSystemEvents). */
function Events() {
  const { t } = useI18n();
  const { data: events = NONE } = useQuery(systemEventsQuery());
  return (
    <section aria-labelledby="system-events" className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border border-border bg-card lg:flex-[2]">
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-4 py-3">
        <h2 id="system-events" className="text-sm font-semibold">Recent automatic events</h2>
        <Link to="/admin/$section" params={{ section: "activitylog" }} className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline">
          Activity log <ArrowRight className="h-3 w-3 rtl:rotate-180" aria-hidden="true" />
        </Link>
      </div>
      {events.length === 0 ? (
        <div className="grid flex-1 place-items-center p-8 text-center text-sm text-muted-foreground">
          <div><History className="mx-auto mb-2 h-6 w-6 opacity-50" aria-hidden="true" />{t.admin.lifecycle.bellEmpty}</div>
        </div>
      ) : (
        <ol className="max-h-96 min-h-0 flex-1 divide-y divide-border overflow-y-auto lg:max-h-none">
          {events.map((e) => {
            const ev = describeEvent(e, t);
            return (
              <li key={e.id} className="px-4 py-2.5">
                <div className="flex items-baseline justify-between gap-3">
                  <span className={cn("text-sm font-medium", ev.recovered && "text-warning")}>{ev.label}</span>
                  <time dateTime={e.created_date} className="shrink-0 text-xs tabular-nums text-muted-foreground">{new Date(e.created_date).toLocaleString("en-GB", { dateStyle: "short", timeStyle: "short" })}</time>
                </div>
                {ev.detail && <p className="mt-0.5 text-xs text-muted-foreground">{ev.detail}</p>}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
