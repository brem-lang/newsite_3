import React, { useState, useEffect } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogClose, DialogForm } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { base44 } from "@/api/base44Client";
import { useI18n } from "@/lib/i18n";
import { toast } from "sonner";

import { formatMoney } from "@/lib/currency";
export default function RefundRequestDialog({ transaction, open, onOpenChange, onSubmitted }) {
  const { t } = useI18n();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => { if (!open) setReason(""); }, [open]);

  const submit = async () => {
    if (!transaction) return;
    setBusy(true);
    try {
      const res = await base44.functions.invoke("requestRefund", {
        original_transaction_id: transaction.id,
        reason
      });
      if (res.data?.error) {
        const code = res.data.error;
        toast.error(
          code === "already_requested" ? t.refund.alreadyRequested
            : code === "auction_live" ? (t.refund.auctionLive || t.refund.notRefundable)
            : code === "already_refunded" ? (t.refund.alreadyRefunded || t.refund.notRefundable)
            : code === "auction_has_winner" ? (t.refund.auctionHasWinner || "Entry and number fees aren't refundable once the auction has a winner.")
            : t.refund.notRefundable
        );
        return;
      }
      toast.success(t.refund.requested);
      onSubmitted?.();
      onOpenChange(false);
    } catch (e) {
      toast.error(e.message || "Error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm">
        <DialogForm onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <DialogHeader><DialogTitle>{t.refund.request}</DialogTitle></DialogHeader>
          <div className="grid gap-4">
            <p className="text-sm text-muted-foreground">{formatMoney(Math.abs(transaction?.amount || 0))}</p>
            <Textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t.refund.reason} rows={3} />
          </div>
          <DialogFooter>
            <DialogClose asChild><Button variant="outline">{t.admin.cancel}</Button></DialogClose>
            <Button type="submit" disabled={busy}>{busy ? t.refund.submitting : t.refund.submit}</Button>
          </DialogFooter>
        </DialogForm>
      </DialogContent>
    </Dialog>
  );
}