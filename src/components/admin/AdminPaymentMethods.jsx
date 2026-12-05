import React, { useCallback, useState } from "react";
import { CreditCard, Plus, Pencil, Trash2, X, Check, Coins } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { useQueryClient } from "@tanstack/react-query";
import { useAdminData, adminSection, warmAdmin } from "@/lib/queries/admin";
import { adminKeys } from "@/lib/queries/keys";
import { configKeys } from "@/lib/queries/keys";
import { useI18n } from "@/lib/i18n";
import { toast } from "sonner";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { FormField } from "@/components/ui/form-field";
import { cn } from "@/lib/utils";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogClose, DialogForm
} from "@/components/ui/dialog";
import SelectField from "@/components/ui/select-field";
import { currencySymbol, topupRatesQuery, useTopupRates } from "@/lib/topup";
import { CurrencyRateCard, AddCurrencyDialog, RateHistory, useCanManageRates } from "@/components/admin/AdminTopupRates";

const NONE = [];
// Tab for card gateways that charge USD directly (no top-up currency).
const USD_TAB = "";

const loadSection = async () => {
  const rows = await base44.entities.PaymentMethod.list("display_order", 100);
  return { methods: rows || [] };
};

/** Route loader: everything this panel paints, before it opens. */
export const prefetch = (qc) =>
  Promise.all([
    warmAdmin(qc, adminSection(adminKeys.paymentMethods(), loadSection)),
    qc.prefetchQuery(topupRatesQuery()),
  ]);

/**
 * Admin → Payment methods, grouped by the currency members pay in. One tab
 * per top-up currency: its rate / fee / limits, then the methods (GCash,
 * bank transfer…) that take that currency. Card gateways with no currency
 * charge USD directly and sit under their own tab.
 */
export default function AdminPaymentMethods() {
  const { t } = useI18n();
  const askConfirm = useConfirm();
  const m = t.admin.payments;
  const qc = useQueryClient();
  const { data, isPending: loading, refresh } = useAdminData(adminKeys.paymentMethods(), loadSection);
  const methods = data?.methods ?? NONE;
  const rates = useTopupRates();
  const canManageRates = useCanManageRates();
  const [tab, setTab] = useState(null);
  const [addingCurrency, setAddingCurrency] = useState(false);
  const [dialog, setDialog] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState(emptyForm());

  // Re-read this panel and the site-wide payment-method / settings caches.
  const load = useCallback(() => {
    refresh();
    qc.invalidateQueries({ queryKey: configKeys.paymentMethods() });
    qc.invalidateQueries({ queryKey: configKeys.settings() });
  }, [refresh, qc]);

  const usdMethods = methods.filter((x) => !x.currency);
  const tabs = [
    ...rates.all.map((r) => ({ key: r.currency, rate: r })),
    ...(usdMethods.length ? [{ key: USD_TAB, rate: null }] : []),
  ];
  const active = tabs.find((x) => x.key === tab) || tabs[0] || null;
  const tabMethods = active ? methods.filter((x) => (x.currency || USD_TAB) === active.key) : NONE;

  const openNew = () => {
    const currency = active?.key ?? "PHP";
    setForm({ ...emptyForm(), currency, type: currency ? "manual" : "live_gateway" });
    setDialog(true);
  };
  const openEdit = (method) => {
    setForm({ ...emptyForm(), ...method, currency: method.currency || "", id: method.id, hasCred: method.type === "live_gateway" });
    if (method.type === "live_gateway") {
      base44.entities.PaymentMethodCredential.filter({ payment_method_id: method.id }).then((rows) => {
        const c = rows?.[0] || {};
        setForm((f) => ({ ...f, credId: c.id || "", secret_key: c.secret_key || "", publishable_key: c.publishable_key || "" }));
      }).catch(() => {});
    }
    setDialog(true);
  };

  const save = async () => {
    if (!form.name) return toast.error(m.methodName);
    setBusy(true);
    try {
      let methodId = form.id;
      const payload = {
        name: form.name,
        type: form.type,
        provider: form.provider,
        logo: form.logo,
        instructions: form.instructions,
        enabled: form.enabled,
        display_order: Number(form.display_order) || 0,
        // Manual methods always take a top-up currency; none (USD direct) is only for card gateways.
        currency: form.currency || (form.type === "live_gateway" ? null : rates.all[0]?.currency || "PHP")
      };
      if (form.id) {
        await base44.entities.PaymentMethod.update(form.id, payload);
      } else {
        const created = await base44.entities.PaymentMethod.create(payload);
        methodId = created.id;
      }
      if (form.type === "live_gateway" && methodId) {
        const cred = { payment_method_id: methodId, secret_key: form.secret_key, publishable_key: form.publishable_key };
        if (form.credId) await base44.entities.PaymentMethodCredential.update(form.credId, cred);
        else await base44.entities.PaymentMethodCredential.create(cred);
      }
      toast.success(m.saved);
      setDialog(false);
      setTab(payload.currency || USD_TAB);
      load();
    } catch (e) {
      toast.error(e.message || "Error");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id) => {
    if (!(await askConfirm({ title: t.admin.confirm.deletePaymentMethod, description: t.admin.confirm.cannotUndo, confirmLabel: t.admin.confirm.delete, destructive: true }))) return;
    try {
      const creds = await base44.entities.PaymentMethodCredential.filter({ payment_method_id: id });
      if (creds?.[0]) await base44.entities.PaymentMethodCredential.delete(creds[0].id);
      await base44.entities.PaymentMethod.delete(id);
      toast.success(m.deleted);
      load();
    } catch (e) {
      toast.error(e.message || "Error");
    }
  };

  const toggleEnabled = async (method) => {
    try {
      await base44.entities.PaymentMethod.update(method.id, { enabled: !method.enabled });
      load();
    } catch (e) { toast.error(e.message || "Error"); }
  };

  if (loading || rates.loading) return null;

  const typeLabel = (type) => ({
    live_gateway: m.typeLive, manual: m.typeManual, transfer: m.typeTransfer, cod: m.typeCod
  })[type] || type;

  const tabSign = (x) => (x.rate ? currencySymbol(x.key) : "$");
  const tabTitle = (x) => (x.rate ? x.key : m.usdTab);
  const tabCount = (x) => methods.filter((y) => (y.currency || USD_TAB) === x.key).length;

  return (
    <div className="space-y-5">
      <div className="admin-page-header flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h2 className="font-heading text-xl font-bold tracking-tight flex items-center gap-2"><CreditCard className="w-5 h-5" />{m.methods}</h2>
          <p className="text-muted-foreground mt-1 text-sm">{m.methodsByCurrencySub}</p>
        </div>
        {canManageRates ? (
          <Button variant="outline" onClick={() => setAddingCurrency(true)} className="gap-2"><Coins className="w-4 h-4" />{m.rateAdd}</Button>
        ) : null}
      </div>

      {/* Currency tabs */}
      {tabs.length > 0 ? (
        <div className="flex gap-2 overflow-x-auto pb-1" role="tablist" aria-label={m.rateTitle}>
          {tabs.map((x) => {
            const on = active?.key === x.key;
            const open = x.rate ? x.rate.enabled && x.rate.rate : true;
            return (
              <button
                key={x.key || "usd"}
                type="button"
                role="tab"
                aria-selected={on}
                onClick={() => setTab(x.key)}
                className={cn(
                  "flex shrink-0 items-center gap-2.5 rounded-xl border px-3 py-2 text-start transition-colors",
                  on ? "border-primary bg-primary/10" : "border-border bg-card hover:bg-secondary/60"
                )}
              >
                <span className={cn("grid h-9 w-9 place-items-center rounded-lg font-display text-base font-extrabold", on ? "bg-primary text-primary-foreground" : "bg-secondary text-foreground")}>
                  {tabSign(x)}
                </span>
                <span className="min-w-0">
                  <span className="flex items-center gap-1.5 text-sm font-bold">
                    {tabTitle(x)}
                    <span className={cn("h-2 w-2 rounded-full", open ? "bg-success" : "bg-muted-foreground/40")} aria-hidden="true" />
                  </span>
                  <span className="block text-[11px] text-muted-foreground">
                    {x.rate?.name ? `${x.rate.name} · ` : ""}{m.methodCount.replace("{count}", tabCount(x))}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      ) : (
        <div className="rounded-2xl border border-dashed border-border p-10 text-center text-muted-foreground text-sm">{m.rateNotSet}</div>
      )}

      {active ? (
        <div className="space-y-4" role="tabpanel">
          {active.rate ? <CurrencyRateCard rate={active.rate} methodCount={tabMethods.filter((x) => x.enabled).length} /> : (
            <p className="rounded-xl border border-border bg-muted/30 px-4 py-3 text-xs text-muted-foreground">{m.usdTabNote}</p>
          )}

          <div className="flex items-center justify-between gap-3">
            <h3 className="font-heading text-base font-semibold">
              {m.methodsIn.replace("{currency}", tabTitle(active))}
            </h3>
            <Button size="sm" onClick={openNew} className="gap-1.5"><Plus className="w-4 h-4" />{m.addMethod}</Button>
          </div>

          {tabMethods.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-border p-8 text-center text-muted-foreground text-sm">{m.noMethodsIn.replace("{currency}", tabTitle(active))}</div>
          ) : (
            <div className="grid sm:grid-cols-2 gap-3">
              {tabMethods.map((method) => (
                <div key={method.id} className={cn("rounded-2xl border border-border bg-card p-4", !method.enabled && "opacity-70")}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      {method.logo ? <img src={method.logo} alt="" className="w-10 h-10 rounded-lg object-cover" /> : <div className="w-10 h-10 rounded-lg bg-secondary grid place-items-center"><CreditCard className="w-5 h-5 text-muted-foreground" /></div>}
                      <div className="min-w-0">
                        <p className="font-semibold truncate">{method.name}</p>
                        <p className="text-xs text-muted-foreground">{typeLabel(method.type)} {method.provider ? `· ${method.provider}` : ""}</p>
                      </div>
                    </div>
                    <span className={cn("inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-1 rounded-full", method.enabled ? "bg-success/10 text-success" : "bg-muted text-muted-foreground")}>
                      {method.enabled ? <Check className="w-3 h-3" /> : <X className="w-3 h-3" />}
                      {method.enabled ? m.methodEnabled : m.methodDisabled}
                    </span>
                  </div>
                  {method.instructions && <p className="text-xs text-muted-foreground mt-3 line-clamp-2 whitespace-pre-line">{method.instructions}</p>}
                  <div className="flex items-center gap-2 mt-3">
                    <Button variant="outline" size="sm" onClick={() => openEdit(method)} className="gap-1.5"><Pencil className="w-3.5 h-3.5" />{t.admin.edit}</Button>
                    <Button variant="outline" size="sm" onClick={() => toggleEnabled(method)}>{method.enabled ? m.disable : m.enable}</Button>
                    <Button variant="ghost" size="sm" onClick={() => remove(method.id)} className="text-destructive hover:text-destructive gap-1.5"><Trash2 className="w-3.5 h-3.5" />{t.admin.delete}</Button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {active.rate ? <RateHistory currency={active.key} /> : null}
        </div>
      ) : null}

      <AddCurrencyDialog
        open={addingCurrency}
        onOpenChange={setAddingCurrency}
        existing={rates.all.map((r) => r.currency)}
        onAdded={(code) => setTab(code)}
      />

      <Dialog open={dialog} onOpenChange={setDialog}>
        <DialogContent>
          <DialogForm onSubmit={(e) => { e.preventDefault(); save(); }}>
            <DialogHeader><DialogTitle>{form.id ? t.admin.edit : m.addMethod}</DialogTitle></DialogHeader>
            <div className="grid gap-4">
              <Field label={m.methodName}>
                <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              </Field>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label={m.methodType}>
                  <SelectField value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}
                    className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm">
                    {["live_gateway", "manual", "transfer", "cod"].map((tp) => <option key={tp} value={tp}>{typeLabel(tp)}</option>)}
                  </SelectField>
                </Field>
                <Field label={m.methodCurrency}>
                  <SelectField value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })}
                    className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm">
                    {form.type === "live_gateway" ? <option value="">{m.methodCurrencyUsd}</option> : null}
                    {rates.all.map((r) => (
                      <option key={r.currency} value={r.currency}>
                        {currencySymbol(r.currency)} {r.currency}{r.name ? ` · ${r.name}` : ""}{r.enabled && r.rate ? "" : ` (${m.rateStatusClosed})`}
                      </option>
                    ))}
                  </SelectField>
                </Field>
              </div>
              <Field label={m.methodProvider}>
                <Input value={form.provider} onChange={(e) => setForm({ ...form, provider: e.target.value })} placeholder="stripe, paypal…" disabled={form.type !== "live_gateway"} />
              </Field>
              <Field label={m.methodLogo}>
                <Input value={form.logo} onChange={(e) => setForm({ ...form, logo: e.target.value })} placeholder="https://…" />
              </Field>
              <Field label={m.methodInstructions}>
                <Textarea value={form.instructions} onChange={(e) => setForm({ ...form, instructions: e.target.value })} />
              </Field>
              {form.type === "live_gateway" && (
                <div className="space-y-3 rounded-xl bg-muted/30 border border-border p-3">
                  <p className="text-xs font-semibold text-muted-foreground">{t.admin.payments.credentials}</p>
                  <Field label={m.methodSecret}><Input type="password" value={form.secret_key} onChange={(e) => setForm({ ...form, secret_key: e.target.value })} placeholder="sk_live_…" /></Field>
                  <Field label={m.methodPublishable}><Input value={form.publishable_key} onChange={(e) => setForm({ ...form, publishable_key: e.target.value })} placeholder="pk_live_…" /></Field>
                </div>
              )}
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} className="w-4 h-4" />
                {m.methodEnabled}
              </label>
            </div>
            <DialogFooter>
              <DialogClose asChild><Button variant="outline">{t.admin.cancel}</Button></DialogClose>
              <Button type="submit" disabled={busy}>{busy ? t.admin.saving : t.admin.save}</Button>
            </DialogFooter>
          </DialogForm>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function emptyForm() {
  return { id: "", name: "", type: "manual", currency: "PHP", provider: "", logo: "", instructions: "", enabled: true, display_order: 0, secret_key: "", publishable_key: "", credId: "" };
}

function Field({ label, children }) {
  return <FormField label={label} className="space-y-1" labelClassName="text-xs">{children}</FormField>;
}
