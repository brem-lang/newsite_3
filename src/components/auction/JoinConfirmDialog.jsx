import React from "react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useI18n } from "@/lib/i18n";

import { formatNumber } from "@/lib/currency";
const fmt = (n) => formatNumber(n);

/** Asks before the entry fee leaves the wallet: fee, balance now and after. */
export default function JoinConfirmDialog({ open, onOpenChange, fee, balance, symbol = "$", title, openNumbers = false, onConfirm }) {
  const { t } = useI18n();
  const j = t.auction.joinConfirm;
  const after = Number(balance || 0) - Number(fee || 0);
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{j.title.replace("{fee}", `${symbol}${fmt(fee)}`)}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2 text-sm text-muted-foreground">
              {title && <p className="font-medium text-foreground">{title}</p>}
              <p>{j.balance.replace("{before}", `${symbol}${fmt(balance)}`).replace("{after}", `${symbol}${fmt(after)}`)}</p>
              <p>{openNumbers ? j.noteOpenNumbers : j.note}</p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t.common.cancel}</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>{j.confirm.replace("{fee}", `${symbol}${fmt(fee)}`)}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
