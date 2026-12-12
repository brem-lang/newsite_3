import React, { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { auctionQueries, useFulfilment } from "@/lib/queries/auctions";
import { useMe } from "@/lib/queries/account";
import { fulfilmentKeys } from "@/lib/queries/keys";
import { Truck, PackageCheck, MapPin, Clock, CheckCircle2, Receipt } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { useI18n } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

import { formatMoney } from "@/lib/currency";
const SHIPPING_STEPS = ["pending", "shipped", "delivered", "confirmed"];
const PICKUP_STEPS = ["pending", "ready", "collected", "confirmed"];
const PICKUP_NOTES_MAX = 500;
const EMPTY_ADDR = { name: "", phone: "", line1: "", line2: "", city: "", state: "", country: "", zip: "" };

/** The shipping form's starting values, from the member's saved account details. */
function addressFromProfile(p) {
  if (!p) return EMPTY_ADDR;
  const name = [p.first_name, p.last_name].filter(Boolean).join(" ").trim() || p.full_name || "";
  return {
    name,
    phone: p.phone || "",
    line1: p.address_line1 || "",
    line2: p.address_line2 || "",
    city: p.address_city || "",
    state: p.address_state || "",
    country: p.address_country || "",
    zip: p.address_zip || "",
  };
}

export default function WinnerClaim({ auction, user }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const isWinner = !!auction?.id && !!user?.id && auction.winner_id === user.id;
  const { data: f = null, isPending: loadingF } = useFulfilment(auction?.id, user?.id, isWinner);
  const { data: payment = null } = useQuery({ ...auctionQueries.winnerPayment(auction?.id), enabled: isWinner });
  const setF = (next) => qc.setQueryData(fulfilmentKeys.claim(auction.id, user.id), next);
  const [method, setMethod] = useState("shipping");
  const { data: me = null } = useMe(isWinner);
  const [addr, setAddr] = useState(EMPTY_ADDR);
  // Fill the form from the account once, when the profile arrives; the
  // winner can still change anything (nothing is saved back to the account).
  const prefilled = useRef(false);
  useEffect(() => {
    if (prefilled.current || !me) return;
    prefilled.current = true;
    setAddr((cur) => {
      const from = addressFromProfile(me);
      const next = { ...cur };
      for (const k of Object.keys(next)) if (!next[k]) next[k] = from[k];
      return next;
    });
  }, [me]);
  const noSavedAddress = !!me && !me.address_line1 && !me.address_city;
  const [pickupNotes, setPickupNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);

  if (!auction || !user || auction.winner_id !== user.id) return null;
  if (loadingF) return null;

  const submit = async () => {
    setSubmitting(true);
    try {
      const body = { auction_id: auction.id, method };
      if (method === "shipping") body.address = addr;
      else body.pickup_notes = pickupNotes.trim();
      const res = await base44.functions.invoke("claimFulfilment", body);
      if (res.data?.error) { toast.error(res.data.error); return; }
      setF(res.data.fulfilment);
      // The bell drops "Pay now" for a win once its details are in.
      qc.invalidateQueries({ queryKey: ["fulfilment", "mine", user.id] });
      toast.success(t.fulfilment.yourOrder);
    } catch (e) {
      toast.error(e.message || "Error");
    } finally {
      setSubmitting(false);
    }
  };

  const PaymentBanner = () => {
    if (!payment) return null;
    const paid = payment.status === "paid";
    return (
      <div className={cn("rounded-xl border p-4 space-y-1.5", paid ? "border-success/30 bg-success/10" : "border-warning/30 bg-warning/10")}>
        <div className={cn("flex items-center gap-2 font-bold", paid ? "text-success" : "text-warning")}>
          <Receipt className="w-5 h-5" />
          {paid ? (t.pay?.paid || "Paid") : (t.pay?.amountDue || "Amount due")}: {formatMoney(Number(payment.amount || 0))}
        </div>
        <p className="text-xs text-muted-foreground leading-relaxed">
          {paid
            ? (t.pay?.paidNote || "Your payment is confirmed. We will process your order.")
            : f
              ? (t.pay?.detailsReceivedHint || "We have your delivery details. Our team will contact you with the payment instructions; your item ships (or is ready for pickup) once your payment is received.")
              : (t.pay?.payFirstHint || "Nothing was deducted from your wallet. Send your delivery details below and our team will contact you with the payment instructions. Your item ships once your payment is received.")}
        </p>
      </div>
    );
  };

  if (f) {
    const steps = f.method === "pickup" ? PICKUP_STEPS : SHIPPING_STEPS;
    const idx = Math.max(0, steps.indexOf(f.status));
    return (
      <div className="space-y-4">
      <PaymentBanner />
      <div className="native-panel rounded-xl p-5 space-y-4">
        <div className="flex items-center gap-2 font-bold text-accent"><PackageCheck className="w-5 h-5" /> {t.fulfilment.yourOrder}</div>
        <p className="text-xs text-muted-foreground leading-relaxed">{t.fulfilment.sentNote}</p>
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <span>{t.fulfilment.method}:</span>
          <span className="font-semibold text-foreground">{f.method === "shipping" ? t.fulfilment.methodShip : t.fulfilment.methodPickup}</span>
        </div>
        {f.method === "shipping" && (f.address_line1 || f.address_city) && (
          <div className="flex items-start gap-2 text-sm text-muted-foreground">
            <MapPin className="w-4 h-4 mt-0.5 text-accent shrink-0" />
            <span>{[f.address_name, f.address_line1, f.address_line2, f.address_city, f.address_state, f.address_country, f.address_zip].filter(Boolean).join(", ")}</span>
          </div>
        )}
        {f.method === "pickup" && f.pickup_notes && (
          <div className="flex items-start gap-2 text-sm text-muted-foreground">
            <MapPin className="w-4 h-4 mt-0.5 text-primary shrink-0" />
            <span className="whitespace-pre-line break-words">{f.pickup_notes}</span>
          </div>
        )}
        {f.method === "shipping" && f.carrier && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Truck className="w-4 h-4 text-accent" /> {f.carrier}{f.tracking_number && ` · ${f.tracking_number}`}
          </div>
        )}
        <div className="flex items-center justify-between gap-1 pt-2">
          {steps.map((s, i) => (
            <div key={s} className="flex-1 flex flex-col items-center gap-1.5">
              <div className={cn("w-7 h-7 rounded-full grid place-items-center text-xs", i <= idx ? "bg-accent text-accent-foreground" : "bg-muted text-muted-foreground")}>
                {i < idx ? <CheckCircle2 className="w-4 h-4" /> : i === idx ? <Clock className="w-3.5 h-3.5" /> : i + 1}
              </div>
              <span className={cn("text-[10px] text-center", i <= idx ? "text-foreground" : "text-muted-foreground")}>{t.fulfilment.status[s]}</span>
            </div>
          ))}
        </div>
      </div>
      </div>
    );
  }

  const inputCls = "w-full";

  return (
    <div className="space-y-4">
    <PaymentBanner />
    <div className="native-panel rounded-xl p-5 space-y-4">
      <div className="flex items-center gap-2 font-bold text-foreground"><PackageCheck className="w-5 h-5 text-accent" /> {t.fulfilment.claim}</div>
      <p className="text-xs text-muted-foreground leading-relaxed">{t.fulfilment.manualNote}</p>
      <div className="flex gap-2">
        <Button type="button" variant="outline" onClick={() => setMethod("shipping")} className={cn("flex-1", method === "shipping" ? "border-accent bg-accent/10 text-accent" : "text-muted-foreground")}>
          {t.fulfilment.methodShip}
        </Button>
        <Button type="button" variant="outline" onClick={() => setMethod("pickup")} className={cn("flex-1", method === "pickup" ? "border-primary bg-primary/10 text-primary" : "text-muted-foreground")}>
          {t.fulfilment.methodPickup}
        </Button>
      </div>
      {method === "shipping" ? (
        <div className="grid grid-cols-2 gap-3">
          <Input className={inputCls} placeholder={t.fulfilment.name} value={addr.name} onChange={(e) => setAddr({ ...addr, name: e.target.value })} />
          <Input className={inputCls} placeholder={t.fulfilment.phone} value={addr.phone} onChange={(e) => setAddr({ ...addr, phone: e.target.value })} />
          <Input className={cn(inputCls, "col-span-2")} placeholder={t.fulfilment.line1} value={addr.line1} onChange={(e) => setAddr({ ...addr, line1: e.target.value })} />
          <Input className={cn(inputCls, "col-span-2")} placeholder={t.fulfilment.line2} value={addr.line2} onChange={(e) => setAddr({ ...addr, line2: e.target.value })} />
          <Input className={inputCls} placeholder={t.fulfilment.city} value={addr.city} onChange={(e) => setAddr({ ...addr, city: e.target.value })} />
          <Input className={inputCls} placeholder={t.fulfilment.state} value={addr.state} onChange={(e) => setAddr({ ...addr, state: e.target.value })} />
          <Input className={inputCls} placeholder={t.fulfilment.country} value={addr.country} onChange={(e) => setAddr({ ...addr, country: e.target.value })} />
          <Input className={inputCls} placeholder={t.fulfilment.zip} value={addr.zip} onChange={(e) => setAddr({ ...addr, zip: e.target.value })} />
          {noSavedAddress && <p className="col-span-2 text-[11px] text-muted-foreground">{t.fulfilment.prefillHint}</p>}
        </div>
      ) : (
        <div className="space-y-1.5">
          <label htmlFor="pickup-notes" className="text-sm font-medium text-foreground">{t.fulfilment.pickupNotes}</label>
          <Textarea
            id="pickup-notes"
            rows={3}
            maxLength={PICKUP_NOTES_MAX}
            className="min-h-[88px] resize-none bg-card border-border text-foreground"
            placeholder={t.fulfilment.pickupPlaceholder}
            value={pickupNotes}
            onChange={(e) => setPickupNotes(e.target.value)}
          />
          <div className="flex items-start justify-between gap-3 text-[11px] text-muted-foreground">
            <span>{t.fulfilment.pickupHint}</span>
            <span className="shrink-0 tabular-nums">{pickupNotes.length}/{PICKUP_NOTES_MAX}</span>
          </div>
        </div>
      )}
      <Button onClick={submit} disabled={submitting} className="w-full font-bold">
        {submitting ? t.fulfilment.submitting : t.fulfilment.submit}
      </Button>
    </div>
    </div>
  );
}