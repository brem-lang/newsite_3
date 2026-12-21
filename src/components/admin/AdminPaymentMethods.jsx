import React, { useCallback, useState } from "react";
import { CreditCard, Plus, Pencil, Trash2, X, Check, Coins } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAdminCapabilities, useAdminData, adminSection, warmAdmin } from "@/lib/queries/admin";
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

const credentialKey = (methodId) => [...adminKeys.paymentMethods(), "credential", methodId];

/** Server call that raises its error. */
const callServer = async (name, payload) => {
  const res = await base44.functions.invoke(name, payload);
  if (res.data?.error) throw new Error(res.data.error);
  return res.data;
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
  const { data: caps } = useAdminCapabilities();
  const isSuper = !!caps?.is_super;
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
    setForm({ ...emptyForm(), ...method, currency: method.currency || "", id: method.id });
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
        // If saving the keys fails below, trying again must not add a second method.
        setForm((f) => ({ ...f, id: methodId }));
      }
      // Keys only go in: blank fields keep what is saved, and nothing reads them back.
      if (form.type === "live_gateway" && isSuper && (form.secret_key.trim() || form.publishable_key.trim())) {
        const status = await callServer("setPaymentCredential", {
          payment_method_id: methodId, secret_key: form.secret_key, publishable_key: form.publishable_key,
        });
        qc.setQueryData(credentialKey(methodId), status);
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
      // The database deletes the method's keys with it.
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
    <div className="space-y-3">
      {/* One toolbar: pick the currency, add a currency, add a method to it. */}
      <div className="admin-page-header flex flex-wrap items-center gap-2">
        {tabs.length > 0 && (
          <SelectField
            value={active?.key ?? ""}
            onChange={(e) => setTab(e.target.value)}
            aria-label={m.rateTitle}
            className="h-9 min-w-[220px] max-w-sm rounded-lg border border-input bg-background px-3 text-sm"
          >
            {tabs.map((x) => {
              const open = x.rate ? x.rate.enabled && x.rate.rate : true;
              return (
                <option key={x.key || "usd"} value={x.key}>
                  {tabSign(x)} {tabTitle(x)}{x.rate?.name ? ` · ${x.rate.name}` : ""} · {m.methodCount.replace("{count}", tabCount(x))}{open ? "" : ` (${m.rateStatusClosed})`}
                </option>
              );
            })}
          </SelectField>
        )}
        {canManageRates ? (
          <Button variant="outline" size="sm" onClick={() => setAddingCurrency(true)} className="gap-1.5 px-4 text-xs"><Coins className="w-3.5 h-3.5" />{m.rateAdd}</Button>
        ) : null}
        {active ? (
          <Button size="sm" onClick={openNew} className="ms-auto gap-1.5 px-4 text-xs"><Plus className="w-3.5 h-3.5" />{m.addMethod}</Button>
        ) : null}
      </div>

      {tabs.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border p-10 text-center text-muted-foreground text-sm">{m.rateNotSet}</div>
      ) : null}

      {active ? (
        <div className="space-y-3" role="region" aria-label={m.methodsIn.replace("{currency}", tabTitle(active))}>
          {active.rate ? <CurrencyRateCard rate={active.rate} methodCount={tabMethods.filter((x) => x.enabled).length} /> : (
            <p className="rounded-xl border border-border bg-muted/30 px-4 py-3 text-xs text-muted-foreground">{m.usdTabNote}</p>
          )}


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
                <GatewayKeys methodId={form.id} form={form} setForm={setForm} canEdit={isSuper} />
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
  return { id: "", name: "", type: "manual", currency: "PHP", provider: "", logo: "", instructions: "", enabled: true, display_order: 0, secret_key: "", publishable_key: "" };
}

/**
 * A gateway's keys. Saved keys are never sent to the browser: everyone sees
 * whether one is set and its last 4 characters, super admins can replace it.
 */
function GatewayKeys({ methodId, form, setForm, canEdit }) {
  const { t } = useI18n();
  const m = t.admin.payments;
  const { data, isError } = useQuery({
    queryKey: credentialKey(methodId),
    queryFn: () => callServer("paymentCredentialStatus", { payment_method_id: methodId }),
    enabled: !!methodId,
    staleTime: 0,
  });

  const status = (key) => {
    if (!methodId) return m.keyNotSet;
    if (isError) return m.keyUnknown;
    if (!data) return "…";
    if (!data[key]?.set) return m.keyNotSet;
    return data[key].last4 ? m.keySetEnding.replace("{last4}", data[key].last4) : m.keySet;
  };
  const keyInput = (field, props) => (
    <Input
      value={form[field]}
      onChange={(e) => setForm({ ...form, [field]: e.target.value })}
      autoComplete="off"
      spellCheck={false}
      {...props}
    />
  );

  return (
    <div className="space-y-3 rounded-xl bg-muted/30 border border-border p-3">
      <p className="text-xs font-semibold text-muted-foreground">{m.credentials}</p>
      <Field label={m.methodSecret}>
        {canEdit ? keyInput("secret_key", { type: "password", autoComplete: "new-password", placeholder: "sk_live_…" }) : null}
        <p className="text-xs text-muted-foreground">{status("secret")}</p>
      </Field>
      <Field label={m.methodPublishable}>
        {canEdit ? keyInput("publishable_key", { placeholder: "pk_live_…" }) : null}
        <p className="text-xs text-muted-foreground">{status("publishable")}</p>
      </Field>
      <p className="text-xs text-muted-foreground">{canEdit ? m.keysHint : m.keysSuperOnly}</p>
    </div>
  );
}

function Field({ label, children }) {
  return <FormField label={label} className="space-y-1" labelClassName="text-xs">{children}</FormField>;
}
