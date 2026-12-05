import React, { useEffect, useState } from "react";
import { ArrowRightLeft, History, Loader2 } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { adminKeys, configKeys } from "@/lib/queries/keys";
import { useAdminCapabilities } from "@/lib/queries/admin";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { useI18n } from "@/lib/i18n";
import { formatDateTime } from "@/lib/format";
import { formatPhp, formatRate, quoteTopup, useTopupConfig } from "@/lib/topup";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";

const historyQuery = () => ({
  queryKey: adminKeys.paymentsRateHistory(),
  queryFn: async () => (await base44.entities.TopupRateHistory.list("-created_date", 8).catch(() => [])) || [],
  staleTime: 30_000,
});

/**
 * Admin → Payments: the PHP-per-USD top-up rate, flat fee and limits.
 * Everyone with Payments access sees it; only `fx.manage` may change it.
 * Saving goes through the server (setTopupRate), which validates, stamps the
 * change and writes the history. Submitted requests keep their own rate.
 */
export default function AdminTopupRate() {
  const { t } = useI18n();
  const p = t.admin.payments;
  const qc = useQueryClient();
  const askConfirm = useConfirm();
  const cfg = useTopupConfig();
  const { data: caps } = useAdminCapabilities();
  const canEdit = !!caps && (caps.is_super || (caps.capabilities || []).includes("fx.manage"));
  const { data: history = [] } = useQuery(historyQuery());

  const [form, setForm] = useState({ rate: "", fee: "", min: "", max: "" });
  const [saving, setSaving] = useState(false);

  // Re-seed whenever the saved settings change (including realtime updates).
  useEffect(() => {
    if (cfg.loading) return;
    setForm({
      rate: cfg.rate ? String(cfg.rate) : "",
      fee: String(cfg.fee ?? 0),
      min: String(cfg.min || ""),
      max: String(cfg.max || ""),
    });
  }, [cfg.loading, cfg.rate, cfg.fee, cfg.min, cfg.max]);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const n = { rate: Number(form.rate), fee: Number(form.fee || 0), min: Number(form.min), max: Number(form.max) };
  const dirty = n.rate !== cfg.rate || n.fee !== cfg.fee || n.min !== cfg.min || n.max !== cfg.max;
  const valid = n.rate >= 1 && n.rate <= 1000 && n.fee >= 0 && n.min > 0 && n.max >= n.min && n.fee < n.min;
  const example = valid ? quoteTopup(n.min, n.rate, n.fee) : null;

  const save = async () => {
    const ok = await askConfirm({
      title: p.rateConfirmTitle,
      description: p.rateConfirmText
        .replace("{rate}", formatRate(n.rate))
        .replace("{fee}", formatPhp(n.fee))
        .replace("{min}", formatPhp(n.min))
        .replace("{max}", formatPhp(n.max)),
      confirmLabel: p.rateSave,
    });
    if (!ok) return;
    setSaving(true);
    try {
      const res = await base44.functions.invoke("setTopupRate", n);
      if (res.data?.error) { toast.error(res.data.error); return; }
      toast.success(p.rateSaved);
      qc.invalidateQueries({ queryKey: configKeys.settings() });
      qc.invalidateQueries({ queryKey: adminKeys.paymentsRateHistory() });
    } catch (e) {
      toast.error(e.message || "Error");
    } finally {
      setSaving(false);
    }
  };

  const last = history[0];

  return (
    <section className="rounded-2xl border border-border bg-card p-4 space-y-4">
      <div className="flex items-start gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg border border-accent/25 bg-accent/10 text-accent">
          <ArrowRightLeft className="w-5 h-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="font-heading text-base font-semibold">{p.rateTitle}</h3>
          <p className="text-xs text-muted-foreground">{p.rateSubtitle}</p>
          {cfg.loading ? null : cfg.rate ? (
            <p className="mt-1 text-xs">
              <span className="font-semibold tabular-nums">{formatRate(cfg.rate)}</span>
              {last ? (
                <span className="text-muted-foreground">
                  {" · "}{p.rateUpdated.replace("{when}", formatDateTime(last.created_date)).replace("{who}", last.changed_by_name || "—")}
                </span>
              ) : null}
            </p>
          ) : (
            <p className="mt-1 text-xs font-semibold text-warning">{p.rateNotSet}</p>
          )}
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-4">
        {[
          ["rate", p.rateLabel, "0.0001"],
          ["fee", p.feeLabel, "0.01"],
          ["min", p.minLabel, "0.01"],
          ["max", p.maxLabel, "0.01"],
        ].map(([k, label, step]) => (
          <div key={k} className="space-y-1.5">
            <Label htmlFor={`topup-${k}`} className="text-xs">{label}</Label>
            <Input id={`topup-${k}`} type="number" min="0" step={step} inputMode="decimal" value={form[k]} onChange={set(k)} disabled={!canEdit || saving} className="h-10 tabular-nums" />
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground tabular-nums">
          {example ? p.rateExample.replace("{php}", formatPhp(example.php)).replace("{usd}", `$${example.usd.toFixed(2)}`) : null}
          {!canEdit ? <span className="ms-2">{p.rateReadOnly}</span> : null}
        </p>
        {canEdit ? (
          <Button onClick={save} disabled={saving || !dirty || !valid} className="gap-2">
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}{p.rateSave}
          </Button>
        ) : null}
      </div>

      {history.length > 0 && (
        <details className="group">
          <summary className="flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-muted-foreground">
            <History className="h-3.5 w-3.5" />{p.rateHistory}
          </summary>
          <ul className="mt-2 divide-y divide-border text-xs">
            {history.map((h) => (
              <li key={h.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5 tabular-nums">
                <span>
                  {h.previous_rate ? `${Number(h.previous_rate).toFixed(2)} → ` : ""}
                  <span className="font-semibold">{formatRate(h.rate_php_per_usd)}</span>
                  {" · "}{formatPhp(h.fee_php)} fee · {formatPhp(h.min_php)}–{formatPhp(h.max_php)}
                </span>
                <span className="text-muted-foreground">{formatDateTime(h.created_date)} · {h.changed_by_name || "—"}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
