import React, { useState } from "react";
import { ArrowRightLeft, History, Loader2, Plus } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { adminKeys, configKeys } from "@/lib/queries/keys";
import { useAdminCapabilities } from "@/lib/queries/admin";
import { usePaymentMethods } from "@/lib/queries/config";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { useI18n } from "@/lib/i18n";
import { formatDateTime } from "@/lib/format";
import { formatIn, formatRate, quoteTopup, useTopupRates, methodsFor } from "@/lib/topup";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

const NONE = [];

const historyQuery = () => ({
  queryKey: adminKeys.paymentsRateHistory(),
  queryFn: async () => (await base44.entities.TopupRateHistory.list("-created_date", 12).catch(() => [])) || [],
  staleTime: 30_000,
});

const toForm = (r) => ({
  currency: r.currency,
  name: r.name || "",
  rate: r.rate ? String(r.rate) : "",
  fee: String(r.fee ?? 0),
  min: String(r.min || ""),
  max: String(r.max || ""),
  enabled: !!r.enabled,
});

/**
 * Admin → Payments: the currencies members can top up in. One row per
 * currency: rate (units per $1), flat fee, min / max (in that currency) and
 * whether it's open. Everyone with Payments access sees it; only `fx.manage`
 * may change it. Saving goes through the server (setTopupRate), which
 * validates, logs, and writes the history. Submitted requests keep their rate.
 */
export default function AdminTopupRates() {
  const { t } = useI18n();
  const p = t.admin.payments;
  const qc = useQueryClient();
  const rates = useTopupRates();
  const { data: methods = NONE } = usePaymentMethods();
  const { data: caps } = useAdminCapabilities();
  const canEdit = !!caps && (caps.is_super || (caps.capabilities || []).includes("fx.manage"));
  const { data: history = NONE } = useQuery(historyQuery());
  // New currencies typed in but not saved yet.
  const [drafts, setDrafts] = useState([]);
  const [newCode, setNewCode] = useState("");

  const saved = () => {
    qc.invalidateQueries({ queryKey: configKeys.topupRates() });
    qc.invalidateQueries({ queryKey: adminKeys.paymentsRateHistory() });
  };

  const addDraft = (e) => {
    e.preventDefault();
    const code = newCode.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(code) || code === "USD") return toast.error(p.rateAddHint);
    if (rates.byCurrency[code] || drafts.some((d) => d.currency === code)) return toast.error(code);
    setDrafts((d) => [...d, { currency: code, name: "", rate: null, fee: 0, min: 0, max: 0, enabled: false }]);
    setNewCode("");
  };

  const rows = [...rates.all, ...drafts.filter((d) => !rates.byCurrency[d.currency])];

  return (
    <section className="rounded-2xl border border-border bg-card p-4 space-y-4">
      <div className="flex items-start gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg border border-accent/25 bg-accent/10 text-accent">
          <ArrowRightLeft className="w-5 h-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="font-heading text-base font-semibold">{p.rateTitle}</h3>
          <p className="text-xs text-muted-foreground">{p.rateSubtitle}</p>
          {!rates.loading && rates.usable.length === 0 ? (
            <p className="mt-1 text-xs font-semibold text-warning">{p.rateNotSet}</p>
          ) : null}
          {!canEdit ? <p className="mt-1 text-xs text-muted-foreground">{p.rateReadOnly}</p> : null}
        </div>
      </div>

      <div className="space-y-3">
        {rows.map((r) => (
          <RateRow
            key={r.currency}
            rate={r}
            canEdit={canEdit}
            hasMethods={methodsFor(methods, r.currency).length > 0}
            onSaved={() => {
              setDrafts((d) => d.filter((x) => x.currency !== r.currency));
              saved();
            }}
          />
        ))}
      </div>

      {canEdit ? (
        <form onSubmit={addDraft} className="flex flex-wrap items-end gap-2">
          <div className="space-y-1">
            <Label htmlFor="topup-new-currency" className="text-xs">{p.rateAdd}</Label>
            <Input
              id="topup-new-currency"
              value={newCode}
              onChange={(e) => setNewCode(e.target.value.toUpperCase().slice(0, 3))}
              placeholder={p.rateAddHint}
              className="h-9 w-48 uppercase"
            />
          </div>
          <Button type="submit" variant="outline" size="sm" className="h-9 gap-1.5"><Plus className="h-4 w-4" />{p.rateAdd}</Button>
        </form>
      ) : null}

      {history.length > 0 && (
        <details>
          <summary className="flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-muted-foreground">
            <History className="h-3.5 w-3.5" />{p.rateHistory}
          </summary>
          <ul className="mt-2 divide-y divide-border text-xs">
            {history.map((h) => (
              <li key={h.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5 tabular-nums">
                <span>
                  <span className="font-semibold">{h.currency}</span>{" "}
                  {h.previous_rate ? `${Number(h.previous_rate)} → ` : ""}
                  <span className="font-semibold">{h.rate_per_usd ? formatRate(h.rate_per_usd, h.currency) : "—"}</span>
                  {" · "}{formatIn(h.fee, h.currency)} fee · {formatIn(h.min_amount, h.currency)}–{formatIn(h.max_amount, h.currency)}
                  {h.enabled ? "" : ` · ${p.methodDisabled}`}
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

function RateRow({ rate, canEdit, hasMethods, onSaved }) {
  const { t } = useI18n();
  const p = t.admin.payments;
  const askConfirm = useConfirm();
  // Local edits; re-seeded when the saved row changes (realtime or after save).
  const seedKey = JSON.stringify(toForm(rate));
  const [state, setState] = useState({ key: seedKey, form: toForm(rate) });
  const form = state.key === seedKey ? state.form : toForm(rate);
  const setForm = (next) => setState({ key: seedKey, form: next });
  const [saving, setSaving] = useState(false);

  const cur = rate.currency;
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const n = {
    rate: form.rate === "" ? null : Number(form.rate),
    fee: Number(form.fee || 0),
    min: Number(form.min),
    max: Number(form.max),
  };
  const dirty = JSON.stringify(form) !== seedKey || !rate.id;
  const valid =
    (n.rate === null || (n.rate > 0 && n.rate <= 1_000_000)) &&
    (!form.enabled || n.rate !== null) &&
    n.fee >= 0 && n.min > 0 && n.max >= n.min && n.fee < n.min;
  const example = valid && n.rate ? quoteTopup(n.min, n.rate, n.fee) : null;

  const save = async () => {
    const ok = await askConfirm({
      title: p.rateConfirmTitle.replace("{currency}", cur),
      description: p.rateConfirmText
        .split("{currency}").join(cur)
        .replace("{rate}", n.rate ? formatRate(n.rate, cur) : "—")
        .replace("{fee}", formatIn(n.fee, cur))
        .replace("{min}", formatIn(n.min, cur))
        .replace("{max}", formatIn(n.max, cur))
        .replace("{open}", form.enabled ? "" : p.rateClosedNote),
      confirmLabel: p.rateSave,
    });
    if (!ok) return;
    setSaving(true);
    try {
      const res = await base44.functions.invoke("setTopupRate", {
        currency: cur, name: form.name, rate: n.rate, fee: n.fee, min: n.min, max: n.max, enabled: form.enabled,
      });
      if (res.data?.error) { toast.error(res.data.error); return; }
      toast.success(p.rateSaved.replace("{currency}", cur));
      onSaved();
    } catch (e) {
      toast.error(e.message || "Error");
    } finally {
      setSaving(false);
    }
  };

  const disabled = !canEdit || saving;
  const id = (k) => `topup-${cur}-${k}`;

  return (
    <div className={cn("rounded-xl border p-3 space-y-3", form.enabled ? "border-success/30" : "border-border bg-muted/20")}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="rounded-md bg-secondary px-2 py-1 font-mono text-sm font-bold">{cur}</span>
          <Input
            aria-label={p.rateName}
            value={form.name}
            onChange={set("name")}
            disabled={disabled}
            placeholder={p.rateName}
            className="h-8 w-44 text-sm"
          />
        </div>
        <label className="flex items-center gap-2 text-xs font-semibold">
          <Switch checked={form.enabled} onCheckedChange={(v) => setForm({ ...form, enabled: v })} disabled={disabled} />
          {p.rateEnabled}
        </label>
      </div>

      <div className="grid gap-3 grid-cols-2 sm:grid-cols-4">
        {[
          ["rate", p.rateLabel, "0.000001"],
          ["fee", p.feeLabel, "0.01"],
          ["min", p.minLabel, "0.01"],
          ["max", p.maxLabel, "0.01"],
        ].map(([k, label, step]) => (
          <div key={k} className="space-y-1">
            <Label htmlFor={id(k)} className="text-[11px]">{label} {k === "rate" ? "" : `(${cur})`}</Label>
            <Input id={id(k)} type="number" min="0" step={step} inputMode="decimal" value={form[k]} onChange={set(k)} disabled={disabled} className="h-9 tabular-nums" />
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground tabular-nums">
          {example
            ? p.rateExample.replace("{paid}", formatIn(example.paid, cur)).replace("{usd}", `$${example.usd.toFixed(2)}`)
            : null}
          {rate.updatedAt ? <span className="ms-2">{p.rateUpdated.replace("{when}", formatDateTime(rate.updatedAt))}</span> : null}
          {form.enabled && !hasMethods ? <span className="ms-2 font-medium text-warning">{p.rateNoMethods}</span> : null}
        </p>
        {canEdit ? (
          <Button size="sm" onClick={save} disabled={saving || !dirty || !valid} className="gap-1.5">
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}{p.rateSave}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
