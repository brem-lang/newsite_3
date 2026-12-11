import React, { useState } from "react";
import { History, Loader2 } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { adminKeys, configKeys } from "@/lib/queries/keys";
import { useAdminCapabilities } from "@/lib/queries/admin";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { useI18n } from "@/lib/i18n";
import { formatDateTime } from "@/lib/format";
import { currencySymbol, formatIn, formatRate, quoteTopup } from "@/lib/topup";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogClose, DialogForm, DialogDescription,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

import { formatMoney } from "@/lib/currency";
/*
 * Top-up currencies, shown inside Admin → Payment methods (one tab per
 * currency). Everyone who can open that screen sees them; only `fx.manage`
 * may change them. Saving goes through the server (setTopupRate), which
 * validates, logs to activity_logs, and a trigger writes topup_rate_history.
 * Requests already submitted keep their own rate.
 */

export function useCanManageRates() {
  const { data: caps } = useAdminCapabilities();
  return !!caps && (caps.is_super || (caps.capabilities || []).includes("fx.manage"));
}

export function useInvalidateRates() {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: configKeys.topupRates() });
    qc.invalidateQueries({ queryKey: adminKeys.paymentsRateHistory() });
  };
}

const toForm = (r) => ({
  symbol: r.symbol || "",
  name: r.name || "",
  rate: r.rate ? String(r.rate) : "",
  fee: String(r.fee ?? 0),
  min: String(r.min || ""),
  max: String(r.max || ""),
  enabled: !!r.enabled,
});

/** Shared client-side checks (the server repeats them). */
function check(n) {
  return (
    (n.rate === null || (n.rate > 0 && n.rate <= 1_000_000)) &&
    (!n.enabled || n.rate !== null) &&
    n.symbol.length <= 5 &&
    n.fee >= 0 && n.min > 0 && n.max >= n.min && n.fee < n.min
  );
}

const parse = (form) => ({
  symbol: form.symbol.trim(),
  name: form.name.trim(),
  rate: form.rate === "" ? null : Number(form.rate),
  fee: Number(form.fee || 0),
  min: Number(form.min),
  max: Number(form.max),
  enabled: !!form.enabled,
});

async function saveRate(currency, n) {
  const res = await base44.functions.invoke("setTopupRate", { currency, ...n });
  if (res.data?.error) throw new Error(res.data.error);
  return res.data;
}

/** One currency's settings: sign, name, rate, fee, limits, open/closed. */
export function CurrencyRateCard({ rate, methodCount }) {
  const { t } = useI18n();
  const p = t.admin.payments;
  const canEdit = useCanManageRates();
  const invalidate = useInvalidateRates();
  const askConfirm = useConfirm();
  // Local edits; re-seeded whenever the saved row changes (realtime or after save).
  const seedKey = JSON.stringify(toForm(rate));
  const [state, setState] = useState({ key: seedKey, form: toForm(rate) });
  const form = state.key === seedKey ? state.form : toForm(rate);
  const setForm = (next) => setState({ key: seedKey, form: next });
  const [saving, setSaving] = useState(false);

  const cur = rate.currency;
  const n = parse(form);
  const dirty = JSON.stringify(form) !== seedKey;
  const valid = check(n);
  const example = valid && n.rate ? quoteTopup(n.min, n.rate, n.fee) : null;
  const sign = n.symbol || currencySymbol(cur);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const save = async () => {
    const ok = await askConfirm({
      title: p.rateConfirmTitle.replace("{currency}", cur),
      description: p.rateConfirmText
        .split("{currency}").join(cur)
        .replace("{rate}", n.rate ? `${sign}${n.rate} = $1.00` : "—")
        .replace("{fee}", `${sign}${n.fee.toFixed(2)}`)
        .replace("{min}", `${sign}${n.min.toFixed(2)}`)
        .replace("{max}", `${sign}${n.max.toFixed(2)}`)
        .replace("{open}", n.enabled ? "" : p.rateClosedNote),
      confirmLabel: p.rateSave,
    });
    if (!ok) return;
    setSaving(true);
    try {
      await saveRate(cur, n);
      toast.success(p.rateSaved.replace("{currency}", cur));
      invalidate();
    } catch (e) {
      toast.error(e.message || "Error");
    } finally {
      setSaving(false);
    }
  };

  const disabled = !canEdit || saving;
  const id = (k) => `topup-${cur}-${k}`;
  const status = !rate.rate ? p.rateStatusNoRate : rate.enabled ? p.rateStatusOpen : p.rateStatusClosed;

  return (
    <section className="rounded-2xl border border-border bg-card p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <span className="grid h-12 w-12 shrink-0 place-items-center rounded-xl border border-accent/25 bg-accent/10 font-display text-xl font-extrabold text-accent">
            {sign}
          </span>
          <div className="min-w-0">
            <h3 className="font-heading text-base font-semibold">
              {cur}{rate.name ? <span className="font-normal text-muted-foreground"> · {rate.name}</span> : null}
            </h3>
            <p className="text-xs text-muted-foreground">
              <span className={cn("font-semibold", rate.enabled && rate.rate ? "text-success" : "text-warning")}>{status}</span>
              {rate.updatedAt ? ` · ${p.rateUpdated.replace("{when}", formatDateTime(rate.updatedAt))}` : ""}
            </p>
          </div>
        </div>
        <label className="flex items-center gap-2 rounded-full border border-border px-3 py-1.5 text-xs font-semibold">
          <Switch checked={form.enabled} onCheckedChange={(v) => setForm({ ...form, enabled: v })} disabled={disabled} />
          {p.rateEnabled}
        </label>
      </div>

      <div className="grid gap-3 grid-cols-2 sm:grid-cols-3 lg:grid-cols-6">
        <Field id={id("symbol")} label={p.rateSymbol}>
          <Input id={id("symbol")} value={form.symbol} onChange={set("symbol")} disabled={disabled} maxLength={5} placeholder={currencySymbol(cur)} className="h-10" />
        </Field>
        <Field id={id("name")} label={p.rateName}>
          <Input id={id("name")} value={form.name} onChange={set("name")} disabled={disabled} maxLength={60} className="h-10" />
        </Field>
        <Field id={id("rate")} label={p.rateLabel.replace("{sign}", sign)}>
          <Input id={id("rate")} type="number" min="0" step="0.000001" inputMode="decimal" value={form.rate} onChange={set("rate")} disabled={disabled} className="h-10 tabular-nums" />
        </Field>
        <Field id={id("fee")} label={`${p.feeLabel} (${sign})`}>
          <Input id={id("fee")} type="number" min="0" step="0.01" inputMode="decimal" value={form.fee} onChange={set("fee")} disabled={disabled} className="h-10 tabular-nums" />
        </Field>
        <Field id={id("min")} label={`${p.minLabel} (${sign})`}>
          <Input id={id("min")} type="number" min="0" step="0.01" inputMode="decimal" value={form.min} onChange={set("min")} disabled={disabled} className="h-10 tabular-nums" />
        </Field>
        <Field id={id("max")} label={`${p.maxLabel} (${sign})`}>
          <Input id={id("max")} type="number" min="0" step="0.01" inputMode="decimal" value={form.max} onChange={set("max")} disabled={disabled} className="h-10 tabular-nums" />
        </Field>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
        <div className="text-xs text-muted-foreground tabular-nums space-x-2">
          {example ? (
            <span>
              {p.rateExampleLabel}{" "}
              <span className="font-semibold text-foreground">{sign}{example.paid.toLocaleString("en-US", { minimumFractionDigits: 2 })} → {formatMoney(example.usd)}</span>
            </span>
          ) : null}
          {form.enabled && !methodCount ? <span className="font-medium text-warning">{p.rateNoMethods}</span> : null}
          {!canEdit ? <span>{p.rateReadOnly}</span> : null}
        </div>
        {canEdit ? (
          <Button size="sm" onClick={save} disabled={saving || !dirty || !valid} className="gap-1.5">
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}{p.rateSave}
          </Button>
        ) : null}
      </div>
    </section>
  );
}

function Field({ id, label, children }) {
  return (
    <div className="space-y-1 min-w-0">
      <Label htmlFor={id} className="text-[11px] text-muted-foreground">{label}</Label>
      {children}
    </div>
  );
}

/** Add a currency (saved closed; set its rate and open it afterwards). */
export function AddCurrencyDialog({ open, onOpenChange, existing, onAdded }) {
  const { t } = useI18n();
  const p = t.admin.payments;
  const invalidate = useInvalidateRates();
  const [form, setForm] = useState({ code: "", symbol: "", name: "", min: "", max: "" });
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: k === "code" ? e.target.value.toUpperCase().slice(0, 3) : e.target.value });

  const submit = async (e) => {
    e.preventDefault();
    const code = form.code.trim();
    if (!/^[A-Z]{3}$/.test(code) || code === "USD") return toast.error(p.rateAddHint);
    if (existing.includes(code)) return toast.error(p.rateExists.replace("{currency}", code));
    const n = { symbol: form.symbol.trim(), name: form.name.trim(), rate: null, fee: 0, min: Number(form.min), max: Number(form.max), enabled: false };
    if (!check(n)) return toast.error(p.rateLimitsInvalid);
    setBusy(true);
    try {
      await saveRate(code, n);
      toast.success(p.rateAdded.replace("{currency}", code));
      invalidate();
      setForm({ code: "", symbol: "", name: "", min: "", max: "" });
      onOpenChange(false);
      onAdded?.(code);
    } catch (err) {
      toast.error(err.message || "Error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm">
        <DialogForm onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{p.rateAdd}</DialogTitle>
            <DialogDescription>{p.rateAddText}</DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-3 gap-3">
            <Field id="new-cur-code" label={p.rateCurrency}>
              <Input id="new-cur-code" value={form.code} onChange={set("code")} placeholder="AED" className="h-10 uppercase" autoFocus />
            </Field>
            <Field id="new-cur-symbol" label={p.rateSymbol}>
              <Input id="new-cur-symbol" value={form.symbol} onChange={set("symbol")} maxLength={5} placeholder={form.code ? currencySymbol(form.code) : "د.إ"} className="h-10" />
            </Field>
            <Field id="new-cur-name" label={p.rateName}>
              <Input id="new-cur-name" value={form.name} onChange={set("name")} maxLength={60} placeholder="UAE dirham" className="h-10" />
            </Field>
            <div className="col-span-3 grid grid-cols-2 gap-3">
              <Field id="new-cur-min" label={p.minLabel}>
                <Input id="new-cur-min" type="number" min="0" step="0.01" value={form.min} onChange={set("min")} className="h-10 tabular-nums" />
              </Field>
              <Field id="new-cur-max" label={p.maxLabel}>
                <Input id="new-cur-max" type="number" min="0" step="0.01" value={form.max} onChange={set("max")} className="h-10 tabular-nums" />
              </Field>
            </div>
          </div>
          <DialogFooter>
            <DialogClose asChild><Button type="button" variant="outline">{t.admin.cancel}</Button></DialogClose>
            <Button type="submit" disabled={busy}>{busy ? t.admin.saving : p.rateAdd}</Button>
          </DialogFooter>
        </DialogForm>
      </DialogContent>
    </Dialog>
  );
}

const historyQuery = () => ({
  queryKey: adminKeys.paymentsRateHistory(),
  queryFn: async () => (await base44.entities.TopupRateHistory.list("-created_date", 50).catch(() => [])) || [],
  staleTime: 30_000,
});

/** Recent rate / fee / limit changes for one currency. */
export function RateHistory({ currency }) {
  const { t } = useI18n();
  const p = t.admin.payments;
  const { data = [] } = useQuery(historyQuery());
  const rows = data.filter((h) => h.currency === currency).slice(0, 10);
  if (!rows.length) return null;
  return (
    <details className="rounded-2xl border border-border bg-card px-4 py-3">
      <summary className="flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-muted-foreground">
        <History className="h-3.5 w-3.5" />{p.rateHistory} · {currency}
      </summary>
      <ul className="mt-2 divide-y divide-border text-xs">
        {rows.map((h) => (
          <li key={h.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5 tabular-nums">
            <span>
              {h.previous_rate ? `${Number(h.previous_rate)} → ` : ""}
              <span className="font-semibold">{h.rate_per_usd ? formatRate(h.rate_per_usd, h.currency) : "—"}</span>
              {" · "}{formatIn(h.fee, h.currency)} fee · {formatIn(h.min_amount, h.currency)}–{formatIn(h.max_amount, h.currency)}
              {h.enabled ? ` · ${p.rateStatusOpen}` : ` · ${p.rateStatusClosed}`}
            </span>
            <span className="text-muted-foreground">{formatDateTime(h.created_date)} · {h.changed_by_name || "—"}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}
