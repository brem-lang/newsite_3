import React, { useState, useEffect } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogForm } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { FormField } from "@/components/ui/form-field";
import { base44 } from "@/api/base44Client";
import { useI18n } from "@/lib/i18n";
import { toast } from "sonner";
import { AlertTriangle } from "lucide-react";
import { hoursToMinutes, minutesToHours, formatDuration, NUMBER_STEP } from "@/lib/auction";
import { CURRENCY_SYMBOL, formatMoney } from "@/lib/currency";
import ImagePicker, { isAllowedImageUrl } from "@/components/admin/ImagePicker";
import { useDiscardGuard, useConfirm } from "@/components/admin/ConfirmDialog";
import { logAdminAction } from "@/lib/adminAudit";
import SelectField from "@/components/ui/select-field";
import { allowedStatuses, actionFor, runLifecycle, LOCKED_WHILE_LIVE, endedMessage } from "@/lib/auctionLifecycle";
import AuctionHistory from "@/components/admin/AuctionHistory";
import { useAuctionTaxonomy } from "@/lib/queries/config";
import { useAdminCapabilities } from "@/lib/queries/admin";
import { DateTimePicker, toLocalInput, fromLocalInput } from "@/components/ui/date-time-picker";

/** Audit diff: numbers and timestamps compare by value, not by string form. */
function sameValue(a, b) {
  if ((a ?? "") === "" && (b ?? "") === "") return true;
  if (typeof b === "number") return Number(a) === b;
  if (typeof a === "string" && typeof b === "string" && /^\d{4}-\d\d-\d\dT/.test(a) && /^\d{4}-\d\d-\d\dT/.test(b)) {
    return Date.parse(a) === Date.parse(b);
  }
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

const inputCls ="w-full rounded-lg border border-accent/20 bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring";

function Section({ title, children }) {
  return (
    <section className="native-panel rounded-xl p-4 space-y-4">
      <h4 className="text-xs font-bold uppercase tracking-wider text-accent">{title}</h4>
      {children}
    </section>
  );
}

function Field({ label, children }) {
  return <FormField label={label} labelClassName="text-sm font-medium">{children}</FormField>;
}

export default function AuctionFormDialog({ auction, open, onOpenChange, onSaved }) {
  const { t, format } = useI18n();
  const askConfirm = useConfirm();
  const { markDirty, guard } = useDiscardGuard(open);
  const isEdit = !!auction;
  // Price, duration, seats and fees are frozen while live (guard_auction_writes).
  const live = isEdit && auction.status === "live";
  const [form, setForm] = useState({
    title: "", description: "", image_url: "", category_id: "", brand_id: "",
    entry_fee: 10, max_subscribers: 10, min_participants: 0, start_price: 0,
    bid_increment: 1, duration_hours: 1, status: "open",
    scheduled_start_time: "", mode: "highest", target_price: 0, market_price: 0, bid_fee: 0, bids_per_participant: 5, extra_bid_price: 0, max_extra_numbers: 0,
    bid_rate_limit: 0, bid_rate_window_minutes: 10, min_round_minutes: 5, pool_warn_pct: 20, max_restarts: 3, anti_snipe_seconds: 0, hold_retry_minutes: 1440,
    cost_price: 0, other_cost: 0,
    max_submissions_per_user: 0, max_submissions_per_request: 1, submission_cooldown_seconds: 0
  });
  const [saving, setSaving] = useState(false);
  // Participation limits are super-admin only (the database refuses others).
  const { data: caps = null } = useAdminCapabilities();
  const isSuper = !!caps?.is_super;
  const { categories, brands } = useAuctionTaxonomy();
  // Numbers each participant gets = what they paid to join divided by the bid
  // step, so a $20 join with a $0.10 step buys 200 numbers.
  const [autoQuota, setAutoQuota] = useState(true);
  // "Unlimited" means the only limit is what the participant can pay for:
  // stored as 0 numbers per participant, which the bid engine reads as no cap.
  const [unlimitedQuota, setUnlimitedQuota] = useState(false);
  const computedQuota = Math.max(
    1,
    Math.round((Number(form.entry_fee) || 0) / (Number(form.bid_increment) || 1))
  );
  // Closest to Price: the admin sets free numbers, extra price and extra limit
  // directly; free numbers never carry a per-number fee.
  const onFree = Math.max(1, Math.floor(Number(form.bids_per_participant) || 0));
  const onExtraPrice = Math.max(0, Math.round((Number(form.extra_bid_price) || 0) * 100) / 100);
  const onExtraMax = onExtraPrice > 0 ? Math.max(0, Math.floor(Number(form.max_extra_numbers) || 0)) : 0;
  const onMaxNumber = Math.max(Math.round((Number(form.target_price) || 0) * 100) - 1, 0) / 100;
  const effectiveQuota = form.mode === "closest"
    ? onFree
    : unlimitedQuota
      ? 0
      : (autoQuota ? computedQuota : Math.max(1, Number(form.bids_per_participant) || 1));

  useEffect(() => {
    if (auction) {
      setForm({
        title: auction.title || "", description: auction.description || "",
        image_url: auction.image_url || "", category_id: auction.category_id || "", brand_id: auction.brand_id || "",
        entry_fee: auction.entry_fee ?? 10, max_subscribers: auction.max_subscribers ?? 10,
        min_participants: auction.min_participants ?? 0,
        start_price: auction.start_price ?? 0,
        bid_increment: auction.bid_increment ?? 1, duration_hours: minutesToHours(auction.duration_minutes ?? 60),
        status: auction.status || "open",
        scheduled_start_time: toLocalInput(auction.scheduled_start_time),
        mode: auction.mode || "highest",
        target_price: auction.target_price ?? 0,
        market_price: auction.market_price ?? 0,
        bid_fee: auction.bid_fee ?? 0,
        bids_per_participant: auction.bids_per_participant ?? 5,
        extra_bid_price: auction.extra_bid_price ?? 0,
        max_extra_numbers: auction.max_extra_numbers ?? 0,
        bid_rate_limit: auction.bid_rate_limit ?? 0,
        bid_rate_window_minutes: auction.bid_rate_window_minutes ?? 10,
        min_round_minutes: auction.min_round_minutes ?? 5,
        max_restarts: auction.max_restarts ?? 3,
        anti_snipe_seconds: auction.anti_snipe_seconds ?? 0,
        hold_retry_minutes: auction.hold_retry_minutes ?? 1440,
        pool_warn_pct: auction.pool_warn_pct ?? 20,
        cost_price: auction.cost_price ?? 0,
        other_cost: auction.other_cost ?? 0,
        max_submissions_per_user: auction.max_submissions_per_user ?? 0,
        max_submissions_per_request: auction.max_submissions_per_request ?? 1,
        submission_cooldown_seconds: auction.submission_cooldown_seconds ?? 0
      });
      const autoQ = Math.max(1, Math.round((auction.entry_fee ?? 0) / (auction.bid_increment || 1)));
      setUnlimitedQuota(Number(auction.bids_per_participant ?? 0) === 0);
      setAutoQuota(Number(auction.bids_per_participant ?? 0) === autoQ);
    } else {
      setAutoQuota(true);
      setUnlimitedQuota(false);
      setForm({ title: "", description: "", image_url: "", category_id: "", brand_id: "", entry_fee: 10, max_subscribers: 10, min_participants: 0, start_price: 0, bid_increment: 1, duration_hours: 1, status: "open", scheduled_start_time: "", mode: "highest", target_price: 0, market_price: 0, bid_fee: 0, bids_per_participant: 5, extra_bid_price: 0, max_extra_numbers: 0, bid_rate_limit: 0, bid_rate_window_minutes: 10, min_round_minutes: 5, pool_warn_pct: 20, max_restarts: 3, anti_snipe_seconds: 0, hold_retry_minutes: 1440, cost_price: 0, other_cost: 0, max_submissions_per_user: 0, max_submissions_per_request: 1, submission_cooldown_seconds: 0 });
    }
  }, [auction, open]);

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const L = t.admin.lifecycle;
  // Status changes run a lifecycle action on save; only allowed moves are offered.
  const storedStatus = isEdit ? auction.status || "open" : "open";
  const statusName = {
    open: t.auction.statusOpen, live: t.auction.statusLive, ended: t.auction.statusEnded,
    voided: L.voided, voiding: L.voided, archived: L.archived
  };
  const moveName = {
    startAuction: t.admin.confirm.startLabel,
    closeAuction: t.admin.live?.endNow || t.admin.confirm.closeLabel,
    voidAuction: L.cancel,
    relaunchAuction: L.relaunch,
    archiveAuction: L.archive
  };
  const statusOptions = allowedStatuses(storedStatus).map((s) => ({
    value: s,
    label: s === storedStatus ? statusName[s] : moveName[actionFor(storedStatus, s)] || statusName[s]
  }));

  const modeOptions = [
    { value: "highest", label: t.admin.fields.modeHighest || "Highest bid" },
    { value: "closest", label: t.admin.fields.modeClosest || "Closest to price" }
  ];

  const handleSave = async () => {
    if (!form.title.trim()) { toast.error(t.admin.fields.title); return; }
    if (!isAllowedImageUrl(form.image_url)) { toast.error("Only JPG, PNG, WebP or AVIF images are allowed"); return; }
    if (form.mode === "closest" && !(Number(form.target_price) > 0)) {
      toast.error(t.admin.fields.targetPrice || "Selling price (target)");
      return;
    }
    if (form.mode === "closest" && Math.round(Number(form.target_price) * 100) < 2) {
      toast.error(t.admin.fields.targetPrice || "Selling price (target)");
      return;
    }
    // The winner pays the selling price, so it must be below the market price,
    // or winning would cost the same as buying the item in a shop.
    if (form.mode === "closest" && !live && !(Number(form.market_price) > Number(form.target_price))) {
      toast.error(t.admin.fields.marketPriceTooLow || "Set a market price higher than the selling price, so winning is a real deal.");
      return;
    }
    if (form.mode === "closest" && Number(form.max_extra_numbers) > 0 && !(onExtraPrice > 0)) {
      toast.error(t.admin.fields.onExtraNeedsPrice || "Set a price per extra number, or set maximum extra numbers to 0.");
      return;
    }
    // Cancel & refund is destructive: ask before saving anything.
    if (isEdit && actionFor(storedStatus, form.status) === "voidAuction") {
      const ok = await askConfirm({ title: format(t.admin.confirm.cancelTitle, { title: auction.title }), description: t.admin.confirm.cancelDesc, confirmLabel: t.admin.confirm.cancelLabel, destructive: true });
      if (!ok) return;
    }
    setSaving(true);
    try {
      const payload = {
        title: form.title.trim(),
        description: form.description,
        image_url: form.image_url.trim(),
        category_id: form.category_id || null,
        brand_id: form.brand_id || null,
        entry_fee: Number(form.entry_fee),
        max_subscribers: Number(form.max_subscribers),
        // No maximum exists: the single configured number is the minimum target.
        min_participants: Number(form.max_subscribers) || 0,
        start_price: Number(form.start_price),
        bid_increment: Number(form.bid_increment),
        duration_minutes: hoursToMinutes(form.duration_hours),
        scheduled_start_time: fromLocalInput(form.scheduled_start_time),
        mode: form.mode,
        target_price: form.mode === "closest" ? Number(form.target_price) || 0 : null,
        market_price: form.mode === "closest" ? Number(form.market_price) || null : null,
        bid_fee: 0,
        bids_per_participant: effectiveQuota,
        extra_bid_price: form.mode === "closest" ? onExtraPrice : 0,
        max_extra_numbers: form.mode === "closest" ? onExtraMax : 0,
        bid_rate_limit: Math.max(0, Number(form.bid_rate_limit) || 0),
        bid_rate_window_minutes: Math.max(1, Number(form.bid_rate_window_minutes) || 10),
        min_round_minutes: Math.max(0, Number(form.min_round_minutes) || 0),
        max_restarts: Math.max(0, Number(form.max_restarts) || 0),
        anti_snipe_seconds: Math.max(0, Number(form.anti_snipe_seconds) || 0),
        hold_retry_minutes: Math.max(0, Number(form.hold_retry_minutes) || 0),
        pool_warn_pct: Math.min(100, Math.max(0, Number(form.pool_warn_pct) || 0)),
        cost_price: Math.max(0, Number(form.cost_price) || 0),
        other_cost: Math.max(0, Number(form.other_cost) || 0),
        ...(isSuper ? {
          max_submissions_per_user: Math.max(0, Math.floor(Number(form.max_submissions_per_user) || 0)),
          max_submissions_per_request: Math.min(50, Math.max(1, Math.floor(Number(form.max_submissions_per_request) || 1))),
          submission_cooldown_seconds: Math.min(86400, Math.max(0, Math.floor(Number(form.submission_cooldown_seconds) || 0))),
        } : {})
      };
      // Status, timer, round and price are the server's. A live auction only
      // takes its unlocked fields (the database refuses the rest anyway).
      if (live) LOCKED_WHILE_LIVE.forEach((k) => delete payload[k]);
      let id = auction?.id;
      if (isEdit) {
        await base44.entities.Auction.update(auction.id, payload);
      } else {
        payload.status = "open";
        payload.current_price = payload.start_price;
        payload.subscriber_ids = [];
        id = (await base44.entities.Auction.create(payload))?.id;
      }
      if (id) {
        // Key settings on create; only the changed fields on edit.
        const changed = isEdit
          ? Object.fromEntries(Object.entries(payload).filter(([k, v]) => !sameValue(auction[k], v)))
          : {
              entry_fee: payload.entry_fee, start_price: payload.start_price, bid_increment: payload.bid_increment,
              duration_minutes: payload.duration_minutes, max_subscribers: payload.max_subscribers, mode: payload.mode,
            };
        if (!isEdit || Object.keys(changed).length) {
          logAdminAction(isEdit ? "auction.updated" : "auction.created", {
            targetType: "auction", targetId: id, details: { title: payload.title ?? auction?.title, ...changed },
          });
        }
      }
      // A changed status runs its lifecycle action (Start, End now, Relaunch, Archive).
      const action = actionFor(storedStatus, form.status);
      const result = action && id ? await runLifecycle(action, id) : null;
      if (action === "voidAuction") toast.success(L.cancelled);
      else if (action === "closeAuction") toast.success(endedMessage(t, result, t.admin.saved));
      else toast.success(t.admin.saved);
      onSaved();
      onOpenChange(false);
    } catch (e) {
      toast.error(e.message || "Error");
    } finally {
      setSaving(false);
    }
  };

  // ---- Bidding pace: inline advice + hard validation -----------------------
  const paceLimit = Math.max(0, Number(form.bid_rate_limit) || 0);
  const paceWindow = Math.max(1, Number(form.bid_rate_window_minutes) || 10);
  const durationMins = hoursToMinutes(form.duration_hours) || 0;
  const quota = effectiveQuota;
  const windowsInAuction = paceWindow > 0 ? Math.floor(durationMins / paceWindow) : 0;
  const maxBidsOverAuction = paceLimit > 0 ? windowsInAuction * paceLimit : Infinity;
  const paceIssues = [];
  const F = t.admin.fields;
  const fmt = (tpl, vars) => String(tpl || "").replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ""));
  if (paceLimit > 0) {
    if (paceWindow > durationMins && durationMins > 0) {
      paceIssues.push({
        level: "error",
        text: fmt(F.paceWindowTooLong, {
          window: paceWindow,
          duration: durationMins,
          limit: paceLimit,
          suggest: Math.max(1, Math.floor(durationMins / 2)),
        }),
      });
    }
    paceIssues.push({
      level: "info",
      text: fmt(F.paceResult, {
        limit: paceLimit,
        window: paceWindow,
        windows: windowsInAuction,
        total: Number.isFinite(maxBidsOverAuction) ? maxBidsOverAuction : "∞",
      }),
    });
    if (form.mode === "closest" && Number.isFinite(maxBidsOverAuction) && maxBidsOverAuction < quota) {
      paceIssues.push({
        level: "warn",
        text: fmt(F.paceConflict, { quota, total: maxBidsOverAuction }),
      });
    }
    if (form.mode === "closest" && paceLimit >= quota) {
      paceIssues.push({
        level: "warn",
        text: fmt(F.paceWeak, { limit: paceLimit, quota, suggest: Math.max(1, Math.ceil(quota / 3)) }),
      });
    }
  } else {
    paceIssues.push({ level: "info", text: F.paceOff });
  }
  // ---- Closest mode: number space advice (never blocks saving) ----
  // The pool is counted in integer cents: each whole unit holds 100 numbers.
  // The auction shortens its own timer as free numbers run out, so a small pool
  // just means a shorter round, not a broken auction.
  const poolIssues = [];
  if (form.mode === "closest") {
    // Numbers are any cent from 0.01 up to 1¢ below the selling price; the bid
    // increment is a Highest bid setting and never changes this pool.
    const stepCents = Math.round(NUMBER_STEP * 100);
    const targetCents = Math.max(0, Math.round((Number(form.target_price) || 0) * 100) - 1);
    const seats = Math.max(1, Number(form.max_subscribers) || 1);
    const slots = stepCents > 0 && targetCents > 0 ? Math.floor(targetCents / stepCents) : 0;
    const totalBids = seats * quota;
    if (slots > 0) {
      if (slots <= totalBids) {
        poolIssues.push({
          level: "warn",
          text: fmt(F.poolSmall, { slots, total: totalBids, seats, quota }),
        });
      } else if (slots < totalBids * 3) {
        poolIssues.push({
          level: "warn",
          text: fmt(F.poolTight, { slots, total: totalBids, suggest: totalBids * 3 }),
        });
      }
    }
  }



  const paceBlocked = paceIssues.some((i) => i.level === "error");

  return (
    <Dialog open={open} onOpenChange={guard(onOpenChange)}>
      <DialogContent
        size="xl"
        onChange={markDirty}
        // Fixed height on wide screens so each column can scroll on its own.
        className="lg:h-[calc(100dvh-4rem)]"
        scrollClassName="lg:flex lg:flex-col lg:overflow-hidden"
      >
        <DialogForm onSubmit={(e) => { e.preventDefault(); handleSave(); }}>
          <DialogHeader>
            <DialogTitle>{isEdit ? t.admin.edit : t.admin.new}</DialogTitle>
          </DialogHeader>
          {/* Wide screens: the form scrolls on the left while the image panel
              stays in view on the right. Narrow screens: one scrolling column,
              image first. */}
          <div className="grid gap-4 lg:flex-1 lg:min-h-0 lg:grid-cols-2 lg:grid-rows-[minmax(0,1fr)]">
          <aside className="order-first lg:order-last min-w-0 lg:overflow-y-auto lg:overscroll-contain">
            <Section title={t.admin.fields.imageUrl}>
              <ImagePicker
                value={form.image_url}
                onChange={(v) => set("image_url", v)}
                label={t.admin.fields.imageUrl}
                layout="panel"
              />
            </Section>
            {live && (
              <p className="mt-4 flex items-start gap-2 rounded-xl border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>{L.lockedWhileLive}</span>
              </p>
            )}
          </aside>
          <div className="grid gap-4 content-start min-w-0 lg:overflow-y-auto lg:overscroll-contain lg:pe-2">
            <Section title={t.admin.fields.sectionBasics || "Basics"}>
            <Field label={t.admin.fields.title}>
              <Input value={form.title} onChange={(e) => set("title", e.target.value)} />
            </Field>
            <Field label={t.admin.fields.description}>
              <Textarea value={form.description} onChange={(e) => set("description", e.target.value)} rows={3} />
            </Field>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label={t.admin.fields.category}>
                <SelectField value={form.category_id} onChange={(e) => set("category_id", e.target.value)} className={inputCls}>
                  <option value="">{t.admin.fields.none}</option>
                  {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </SelectField>
              </Field>
              <Field label={t.admin.fields.brand}>
                <SelectField value={form.brand_id} onChange={(e) => set("brand_id", e.target.value)} className={inputCls}>
                  <option value="">{t.admin.fields.none}</option>
                  {brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </SelectField>
              </Field>
            </div>
            </Section>

            <Section title={t.admin.fields.sectionSchedule || "Money, participants & timing"}>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <fieldset disabled={live} className="contents">
              <Field label={t.admin.fields.entryFee}><Input type="number" min="0" step="0.01" value={form.entry_fee} onChange={(e) => set("entry_fee", e.target.value)} /></Field>
              <Field label={t.admin.fields.minParticipants || "Participants needed to close (minimum)"}>
                <Input type="number" min="1" value={form.max_subscribers} onChange={(e) => set("max_subscribers", e.target.value)} />
                <p className="mt-1 text-xs text-muted-foreground">{t.admin.fields.minParticipantsHint || "There is no maximum. Extra participants can always join; the round only closes once this many have joined and the timer has run out."}</p>
              </Field>
              </fieldset>
              <Field label={t.admin.fields.costPrice || "Product cost (what you pay)"}>
                <Input type="number" min="0" step="0.01" value={form.cost_price} onChange={(e) => set("cost_price", e.target.value)} />
                <p className="mt-1 text-xs text-muted-foreground">{t.admin.fields.costPriceHint || "Used to calculate profit for this auction in the Revenue section."}</p>
              </Field>
              <Field label={t.admin.fields.otherCost || "Other costs (shipping, fees...)"}>
                <Input type="number" min="0" step="0.01" value={form.other_cost} onChange={(e) => set("other_cost", e.target.value)} />
              </Field>
              <fieldset disabled={live} className="contents">
              {/* Highest bid only: Closest to Price numbers are any cent below the
                  selling price, so a start price and increment mean nothing there. */}
              {form.mode !== "closest" && (
                <>
                  <Field label={t.admin.fields.startPrice}><Input type="number" min="0" step="0.01" value={form.start_price} onChange={(e) => set("start_price", e.target.value)} /></Field>
                  <Field label={t.admin.fields.bidIncrement}><Input type="number" min="0.01" step="0.01" value={form.bid_increment} onChange={(e) => set("bid_increment", e.target.value)} /></Field>
                </>
              )}
              <Field label={t.admin.fields.durationMinutes}><Input type="number" min="0.25" step="any" value={form.duration_hours} onChange={(e) => set("duration_hours", e.target.value)} /></Field>
              </fieldset>
              <Field label={t.admin.fields.scheduledStart}>
                <DateTimePicker value={form.scheduled_start_time} onChange={(v) => set("scheduled_start_time", v)} disablePast defaultTime="12:00" placeholder={L.scheduleNone} />
                <p className="mt-1 text-xs text-muted-foreground">{L.scheduleHint}</p>
              </Field>
              <Field label={t.admin.fields.status}>
                <SelectField value={form.status} onChange={(e) => set("status", e.target.value)} className={inputCls} disabled={statusOptions.length < 2}>
                  {statusOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </SelectField>
                <p className="mt-1 text-xs text-muted-foreground">{L.statusHint}</p>
              </Field>
            </div>
            </Section>

            <Section title={t.admin.fields.sectionMode || "Auction type & numbers"}>
            <fieldset disabled={live} className="contents">
            <Field label={t.admin.fields.mode || "Auction type"}>
              <SelectField value={form.mode} onChange={(e) => set("mode", e.target.value)} className={inputCls}>
                {modeOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </SelectField>
            </Field>
            </fieldset>
            {form.mode === "closest" && (
              <>
                <fieldset disabled={live} className="contents">
                <Field label={t.admin.fields.targetPrice || "Selling price (target)"}>
                  <Input type="number" min="0" step="0.01" value={form.target_price} onChange={(e) => set("target_price", e.target.value)} />
                  <p className="mt-1 text-xs text-muted-foreground">{t.admin.fields.targetPriceHint || "The winner pays this price."}</p>
                </Field>
                <Field label={t.admin.fields.marketPrice || "Market price"}>
                  <Input type="number" min="0" step="0.01" value={form.market_price} onChange={(e) => set("market_price", e.target.value)} />
                  <p className="mt-1 text-xs text-muted-foreground">{t.admin.fields.marketPriceHint || "The normal shop price, shown to players. Must be higher than the selling price."}</p>
                </Field>
                <Field label={t.admin.fields.onFreeNumbers || "Free numbers per player"}>
                  <Input type="number" min="1" step="1" value={form.bids_per_participant} onChange={(e) => set("bids_per_participant", e.target.value)} />
                  <p className="mt-1 text-xs text-muted-foreground">{t.admin.fields.onFreeNumbersHint || "Included in the entry fee. No charge per free number."}</p>
                </Field>
                <Field label={t.admin.fields.extraBidPrice || "Price per extra number (0 = no extras)"}>
                  <Input type="number" min="0" step="0.01" value={form.extra_bid_price} onChange={(e) => set("extra_bid_price", e.target.value)} />
                  <p className="mt-1 text-xs text-muted-foreground">{t.admin.fields.extraBidPriceHint || "Charged from the wallet when an extra number is submitted, only after all free numbers are used."}</p>
                </Field>
                <Field label={t.admin.fields.onMaxExtra || "Maximum extra numbers per player"}>
                  <Input type="number" min="0" step="1" value={form.max_extra_numbers} onChange={(e) => set("max_extra_numbers", e.target.value)} />
                </Field>
                <p className="rounded-md bg-info/10 px-2 py-1.5 text-[11px] text-info sm:col-span-2">
                  {fmt(t.admin.fields.onSummary || "Each player: {free} free + up to {extra} extra at {price} = max {total} numbers. Valid numbers: {min} to {max}. Highest unique number wins and pays the selling price.", {
                    free: onFree,
                    extra: onExtraMax,
                    price: formatMoney(onExtraPrice),
                    total: onFree + onExtraMax,
                    min: `${CURRENCY_SYMBOL}0.01`,
                    max: formatMoney(onMaxNumber),
                  })}
                </p>
                </fieldset>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <Field label={t.admin.fields.poolWarnPct || "Low number-pool warning (% free)"}>
                    <Input type="number" min="0" max="100" step="1" value={form.pool_warn_pct} onChange={(e) => set("pool_warn_pct", e.target.value)} />
                    <p className="mt-1 text-xs text-muted-foreground">{t.admin.fields.poolWarnPctHint || "The live monitor flashes a warning once free numbers drop to this share of the pool."}</p>
                  </Field>
                </div>
                {poolIssues.length > 0 && (
                  <div className="space-y-1.5">
                    {poolIssues.map((issue, i) => (
                      <p key={i} className="rounded-md bg-warning/10 px-2 py-1.5 text-[11px] font-semibold text-warning">
                        {issue.text}
                      </p>
                    ))}
                  </div>
                )}
              </>
            )}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label={t.admin.fields.antiSnipe || "Anti-sniping extension (seconds, 0 = off)"}>
                <Input type="number" min="0" step="1" value={form.anti_snipe_seconds} onChange={(e) => set("anti_snipe_seconds", e.target.value)} />
                <p className="mt-1 text-xs text-muted-foreground">{t.admin.fields.antiSnipeHint || "A bid placed inside this window before the end pushes the deadline forward by the same number of seconds."}</p>
              </Field>
              <Field label={t.admin.fields.holdRetry || "Winner payment window (minutes)"}>
                <Input type="number" min="0" step="1" value={form.hold_retry_minutes} onChange={(e) => set("hold_retry_minutes", e.target.value)} />
                <p className="mt-1 text-xs text-muted-foreground">{t.admin.fields.holdRetryHint || "How long the winner's funds stay reserved while their manual payment is pending. Afterwards the reservation is released automatically."}</p>
              </Field>
            </div>
            <Field label={t.admin.fields.maxRestarts || "Maximum round restarts"}>
              <Input type="number" min="0" step="1" value={form.max_restarts} onChange={(e) => set("max_restarts", e.target.value)} />
              <p className="mt-1 text-xs text-muted-foreground">{t.admin.fields.maxRestartsHint || "If the minimum participants are still not reached after this many restarts, the auction is voided and every fee is refunded."}</p>
            </Field>
            </Section>
  
            <Section title={t.admin.fields.sectionParticipation || "Fair participation limits"}>
              <p className="text-xs text-muted-foreground">
                {t.admin.fields.participationHint || "Every submission counts, free or paid, including duplicated and cancelled numbers. Adding wallet funds never raises these limits. The daily limit across all auctions is set in Settings."}
              </p>
              {!isSuper && (
                <p className="rounded-md bg-info/10 px-2 py-1.5 text-[11px] text-info">
                  {t.admin.fields.participationSuperOnly || "Only a super admin can change these limits."}
                </p>
              )}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <Field label={t.admin.fields.maxSubmissionsPerUser || "Max submissions per user (0 = no limit)"}>
                  <Input type="number" min="0" step="1" disabled={!isSuper} value={form.max_submissions_per_user} onChange={(e) => set("max_submissions_per_user", e.target.value)} />
                </Field>
                <Field label={t.admin.fields.maxSubmissionsPerRequest || "Max numbers per request"}>
                  <Input type="number" min="1" max="50" step="1" disabled={!isSuper} value={form.max_submissions_per_request} onChange={(e) => set("max_submissions_per_request", e.target.value)} />
                </Field>
                <Field label={t.admin.fields.submissionCooldown || "Cooldown between submissions (seconds, 0 = off)"}>
                  <Input type="number" min="0" step="1" disabled={!isSuper} value={form.submission_cooldown_seconds} onChange={(e) => set("submission_cooldown_seconds", e.target.value)} />
                </Field>
              </div>
            </Section>

            <Section title={t.admin.fields.sectionPace || "Bidding pace"}>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field label={t.admin.fields.bidRateLimit || "Bids allowed per time window (0 = unlimited)"}>
                  <Input type="number" min="0" step="1" value={form.bid_rate_limit} onChange={(e) => set("bid_rate_limit", e.target.value)} />
                </Field>
                <Field label={t.admin.fields.bidRateWindow || "Time window"}>
                  <SelectField value={String(form.bid_rate_window_minutes)} onChange={(e) => set("bid_rate_window_minutes", e.target.value)} className={inputCls}>
                    {[1, 5, 10, 30, 60].map((m) => (
                      <option key={m} value={m}>{formatDuration(m, t)}</option>
                    ))}
                  </SelectField>
                </Field>
              </div>
              <p className="text-xs text-muted-foreground">{t.admin.fields.bidRateHint || "Paces bidding: a participant can place at most this many bids inside the chosen window."}</p>
              <div className="space-y-1.5">
                {paceIssues.map((issue, i) => (
                  <p
                    key={i}
                    className={
                      issue.level === "error"
                        ? "rounded-md bg-destructive/10 px-2 py-1.5 text-[11px] font-semibold text-destructive"
                        : issue.level === "warn"
                          ? "rounded-md bg-warning/10 px-2 py-1.5 text-[11px] font-semibold text-warning"
                          : "rounded-md bg-info/10 px-2 py-1.5 text-[11px] text-info"
                    }
                  >
                    {issue.text}
                  </p>
                ))}
              </div>
            </Section>
            {isEdit && <AuctionHistory auctionId={auction.id} />}
          </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => guard(onOpenChange)(false)}>{t.admin.cancel}</Button>
            <Button className="gold-button" type="submit" disabled={saving || paceBlocked}>{saving ? t.admin.saving : t.admin.save}</Button>
          </DialogFooter>
        </DialogForm>
      </DialogContent>
    </Dialog>
  );
}