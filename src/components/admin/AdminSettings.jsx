import React, { useState } from "react";
import { useBlocker } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Crown, Loader2, Save, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { adminLookups, useAdminCapabilities, useAdminMe, warmAdmin } from "@/lib/queries/admin";
import { adminKeys } from "@/lib/queries/keys";
import { siteSettingsQuery, useSaveSiteSettings } from "@/lib/queries/siteSettings";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import ChangePassword from "@/components/account/ChangePassword";
import PersonalDetailsCard from "@/components/account/profile/PersonalDetailsCard";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import MaintenanceSwitch from "@/components/admin/MaintenanceSwitch";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import SelectField from "@/components/ui/select-field";
import { Textarea } from "@/components/ui/textarea";

const TIMEZONES = [
  "Asia/Manila", "Asia/Dubai", "Asia/Riyadh", "Asia/Jerusalem", "Africa/Cairo",
  "Europe/London", "Europe/Paris", "America/New_York", "America/Los_Angeles", "UTC",
];
/** "Asia/Manila" -> "Manila (GMT+8)" */
const zoneLabel = (zone) => {
  const city = zone.split("/").pop().replace(/_/g, " ");
  try {
    const offset = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "shortOffset" })
      .formatToParts(new Date()).find((part) => part.type === "timeZoneName")?.value;
    return offset && zone !== "UTC" ? `${city} (${offset})` : city;
  } catch {
    return zone;
  }
};

/** The editable fields as the form shows them. Maintenance itself is switched on the spot, not saved here. */
const formOf = (row) => ({
  support_whatsapp: row?.support_whatsapp || "",
  daily_submission_limit: String(row?.daily_submission_limit ?? 0),
  timezone: row?.timezone || "Asia/Jerusalem", // the database's default
  maintenance_message: row?.maintenance_message || "",
});
const TABS = ["site", "account"];

/** Route loader: the settings row and the signed-in staff profile. */
export const prefetch = (qc) => warmAdmin(qc, siteSettingsQuery(), adminLookups.me());

/** Admin → Settings: site-wide options, and the signed-in staff member's own account. */
export default function AdminSettings() {
  const { t } = useI18n();
  const s = t.admin.settings;
  const confirm = useConfirm();
  const [tab, setTab] = useState("site");
  const { data: row, isPending, isError, refetch } = useQuery(siteSettingsQuery());
  const saveSettings = useSaveSiteSettings();
  // Only what was typed is kept here, so a background re-read never overwrites it.
  const [edits, setEdits] = useState({});

  const saved = formOf(row);
  const form = { ...saved, ...edits };
  const changed = Object.keys(edits).filter((k) => edits[k].trim() !== saved[k]);
  const dirty = changed.length > 0;
  const set = (key) => (e) => {
    const { value } = e.target;
    setEdits((prev) => ({ ...prev, [key]: value }));
  };

  useBlocker({
    shouldBlockFn: async () => {
      if (!dirty) return false;
      const c = t.admin.confirm;
      return !(await confirm({
        title: c.discardChangesTitle, description: c.discardChangesDesc,
        confirmLabel: c.discardLabel, cancelLabel: c.keepEditing, destructive: true,
      }));
    },
    enableBeforeUnload: () => dirty,
  });

  const save = (e) => {
    e.preventDefault();
    const values = Object.fromEntries(changed.map((k) => [k, form[k].trim()]));
    if ("daily_submission_limit" in values) {
      const limit = Number(values.daily_submission_limit || 0);
      if (!Number.isInteger(limit) || limit < 0 || limit > 1_000_000) {
        toast.error(s.limitInvalid);
        return;
      }
      values.daily_submission_limit = limit;
    }
    saveSettings.mutate({ row, values }, {
      onSuccess: () => {
        setEdits({});
        toast.success(s.saved);
      },
      onError: (err) => toast.error(err.message || "Error"),
    });
  };

  return (
    <div className="space-y-3 pb-4">
      <div className="sticky top-0 z-10 -mx-1 flex flex-wrap items-center gap-2 bg-background px-1 py-1">
        <div role="group" aria-label={s.sections} className="flex gap-2">
          {TABS.map((id) => (
            <Button key={id} size="sm" variant={tab === id ? "default" : "outline"} aria-pressed={tab === id} onClick={() => setTab(id)} className="px-4 text-xs">
              {s.tabs[id]}
            </Button>
          ))}
        </div>
        {tab === "site" && !isPending && !isError && (
          <div className="ms-auto flex items-center gap-2">
            {dirty && (
              <>
                <span role="status" className="hidden text-xs font-medium text-warning sm:inline">{s.unsaved}</span>
                <Button size="sm" variant="ghost" onClick={() => setEdits({})} disabled={saveSettings.isPending} className="px-3 text-xs">{s.discard}</Button>
              </>
            )}
            <Button type="submit" form="site-settings" size="sm" disabled={!dirty || saveSettings.isPending} className="gap-1.5 px-4 text-xs">
              {saveSettings.isPending
                ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                : <Save className="h-3.5 w-3.5" aria-hidden="true" />}
              {saveSettings.isPending ? t.admin.saving : t.admin.save}
            </Button>
          </div>
        )}
      </div>

      {/* Both stay mounted, so switching between them never loses typed text. */}
      <div hidden={tab !== "site"}>
        {isPending ? null : isError ? (
          <div className="rounded-2xl border border-border bg-card p-10 text-center text-sm text-muted-foreground">
            <p className="mb-3">{s.loadError}</p>
            <Button variant="outline" size="sm" onClick={() => refetch()}>{s.retry}</Button>
          </div>
        ) : (
          <form id="site-settings" onSubmit={save} noValidate className="space-y-4">
            <SiteFields row={row} form={form} set={set} />
          </form>
        )}
      </div>
      <div hidden={tab !== "account"}>
        <MyAccount />
      </div>
    </div>
  );
}

function SiteFields({ row, form, set }) {
  const { t } = useI18n();
  const s = t.admin.settings;
  const { data: caps } = useAdminCapabilities();
  // The database refuses a limit change from anyone else.
  const isSuper = !!caps?.is_super;
  const zones = TIMEZONES.includes(form.timezone) ? TIMEZONES : [form.timezone, ...TIMEZONES];

  return (
    <>
      <Section title={s.supportTitle}>
        <Row id="set-whatsapp" label={s.supportWhatsapp} hint={s.whatsappHint.replace("{value}", t.site.contact.whatsappValue)}>
          <Input id="set-whatsapp" aria-describedby="set-whatsapp-hint" value={form.support_whatsapp} onChange={set("support_whatsapp")} placeholder="+63 917 123 4567" className="h-9 rounded-lg" />
        </Row>
      </Section>

      <Section title={s.limitTitle}>
        <Row id="set-limit" label={s.dailyLimit} hint={isSuper ? s.dailyLimitHint : `${s.dailyLimitHint} ${s.superOnly}`}>
          <Input
            id="set-limit" aria-describedby="set-limit-hint" type="number" inputMode="numeric" min="0" step="1" disabled={!isSuper}
            value={form.daily_submission_limit} onChange={set("daily_submission_limit")} className="h-9 rounded-lg"
          />
        </Row>
        <Row id="set-timezone" label={s.timezone} hint={s.timezoneHint}>
          <SelectField id="set-timezone" aria-describedby="set-timezone-hint" value={form.timezone} onChange={set("timezone")} className="h-9 w-full">
            {zones.map((zone) => <option key={zone} value={zone}>{zoneLabel(zone)}</option>)}
          </SelectField>
        </Row>
      </Section>

      <Section title={s.maintenance} tone={row?.maintenance_mode ? "border-warning/30 bg-warning/5" : "border-border bg-card"}>
        <Row id="set-maintenance" label={s.maintenance} hint={`${s.maintenanceHint} ${s.maintenanceNow}`} plain>
          <MaintenanceSwitch settings={row} labelledBy="set-maintenance-label" />
        </Row>
        <Row id="set-message" label={s.maintenanceMsg} hint={s.maintenanceMsgHint}>
          <Textarea id="set-message" aria-describedby="set-message-hint" rows={3} value={form.maintenance_message} onChange={set("maintenance_message")} placeholder={s.maintenancePlaceholder} />
        </Row>
      </Section>
    </>
  );
}

function Section({ title, tone = "border-border bg-card", children }) {
  return (
    <section className={cn("overflow-hidden rounded-2xl border", tone)}>
      <h2 className="border-b border-border px-4 py-3 text-sm font-semibold">{title}</h2>
      <div className="divide-y divide-border">{children}</div>
    </section>
  );
}

/** One setting: its name and explanation, with the control beside it (under it on phones; `plain` always beside). */
function Row({ id, label, hint, plain = false, children }) {
  const Name = plain ? "p" : "label";
  return (
    <div className={cn("flex px-4 py-4", plain ? "items-center justify-between gap-4" : "flex-col gap-3 md:flex-row md:items-start md:justify-between md:gap-8")}>
      <div className="min-w-0 max-w-xl">
        <Name id={`${id}-label`} {...(!plain && { htmlFor: id })} className="block text-sm font-medium">{label}</Name>
        <p id={`${id}-hint`} className="mt-1 text-xs text-muted-foreground">{hint}</p>
      </div>
      <div className={plain ? "shrink-0" : "w-full shrink-0 md:w-80"}>{children}</div>
    </div>
  );
}

/** The signed-in staff member (staff session, separate from members). */
function MyAccount() {
  const { t } = useI18n();
  const s = t.admin.settings;
  const qc = useQueryClient();
  const user = useAdminMe();
  const { data: caps } = useAdminCapabilities();
  if (!user) return null;

  const name = [user.first_name, user.last_name].filter(Boolean).join(" ") || user.full_name || user.email;
  const initials = name.split(" ").filter(Boolean).slice(0, 2).map((part) => part.charAt(0).toUpperCase()).join("");
  const RoleIcon = caps?.is_super ? Crown : ShieldCheck;
  const role = caps?.is_super ? s.superAdmin : (caps?.staff_role || s.adminRole).replace(/_/g, " ");

  return (
    <div className="space-y-4">
      <section className="flex items-center gap-3 rounded-2xl border border-border bg-card px-4 py-3">
        <span aria-hidden="true" className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-primary/15 text-sm font-bold text-primary">{initials}</span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">{name}</p>
          <p className="truncate text-xs text-muted-foreground">{user.email}</p>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-primary/10 px-2.5 py-1 text-xs font-semibold text-primary">
          <RoleIcon className="h-3.5 w-3.5" aria-hidden="true" /> <span className="inline-block first-letter:uppercase">{role}</span>
        </span>
      </section>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <PersonalDetailsCard user={user} staff onSaved={() => qc.invalidateQueries({ queryKey: adminKeys.me() })} />
        <section className="space-y-4 rounded-2xl border border-border bg-card p-5">
          <div>
            <h2 className="font-heading text-base font-semibold">{s.passwordTitle}</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">{s.passwordHint}</p>
          </div>
          <ChangePassword user={user} embedded />
        </section>
      </div>
    </div>
  );
}
