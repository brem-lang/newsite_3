import React from "react";
import { Loader2, Send } from "lucide-react";
import { toast } from "sonner";
import { useSetTelegramAlert, useTelegramStatus, useTelegramTest } from "@/lib/queries/system";
import { useI18n } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

const ALERTS = [
  { field: "tg_alert_new_topup", label: "newTopup" },
  { field: "tg_alert_decision", label: "decision" },
  { field: "tg_alert_duplicates", label: "duplicates", hint: "duplicatesHint" },
];

/**
 * Admin → System: whether top-up alerts reach the Telegram channel, a test button
 * and a switch per alert. The bot token and channel are set on the server only.
 * `settings` is the site_settings row (undefined until it was read).
 */
export default function TelegramAlertsCard({ settings }) {
  const { t } = useI18n();
  const x = t.admin.telegram;
  const { data: status, isPending, isError } = useTelegramStatus();
  const test = useTelegramTest();
  const save = useSetTelegramAlert();

  const bad = isError || !!status?.problem;
  const badge = isPending ? x.checking : bad ? x.problem : status.configured ? x.configured : x.notConfigured;
  const tone = bad ? "bg-destructive/15 text-destructive" : status?.configured ? "bg-success/15 text-success" : "bg-secondary text-muted-foreground";

  const detail = isPending ? x.about
    : isError ? x.loadError
    : status.problem ? status.problem
    : !status.configured ? x.setupHint
    : [
        status.channel && x.channel.replace("{name}", status.channel),
        status.last_sent_at
          ? x.lastSent.replace("{time}", new Date(status.last_sent_at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }))
          : x.neverSent,
        status.waiting > 0 && x.waiting.replace("{count}", status.waiting),
      ].filter(Boolean).join(" · ");

  const sendTest = () => test.mutate(undefined, {
    onSuccess: () => toast.success(x.testSent),
    onError: (e) => toast.error(e.message),
  });

  return (
    <section aria-labelledby="system-telegram" className="shrink-0 overflow-hidden rounded-2xl border border-border bg-card">
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3">
        <span className={cn("grid h-9 w-9 shrink-0 place-items-center rounded-lg", tone)}><Send className="h-4 w-4" aria-hidden="true" /></span>
        <div className="min-w-0 flex-1">
          <h2 id="system-telegram" className="text-sm font-medium">{x.title}</h2>
          <p className="text-xs text-muted-foreground">{detail}</p>
        </div>
        <span className={cn("shrink-0 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold", tone)}>{badge}</span>
        <Button size="sm" variant="outline" className="h-9 gap-1.5 px-4 text-xs" onClick={sendTest} disabled={!status?.configured || test.isPending}>
          {test.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}{x.test}
        </Button>
      </div>
      <ul className="divide-y divide-border">
        {ALERTS.map(({ field, label, hint }) => (
          <li key={field} className="flex items-center justify-between gap-3 px-4 py-2.5">
            <div className="min-w-0">
              <p id={field} className="text-sm">{x[label]}</p>
              {hint ? <p className="text-xs text-muted-foreground">{x[hint]}</p> : null}
            </div>
            <Switch
              checked={settings?.[field] ?? true}
              disabled={!settings || save.isPending}
              aria-labelledby={field}
              onCheckedChange={(on) => save.mutate({ settings, field, on }, { onError: (e) => toast.error(e.message) })}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}
