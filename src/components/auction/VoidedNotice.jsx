import { Link } from "@tanstack/react-router";
import { Ban, Wallet } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import { voidKind } from "@/lib/auction";
import { cn } from "@/lib/utils";

/**
 * Why a voided round has no winner, shown on the auction page itself (the
 * notification only says it was cancelled / had no winner and links here).
 * Renders nothing unless the auction is voided.
 */
export default function VoidedNotice({ auction, className }) {
  const { t } = useI18n();
  const kind = voidKind(auction);
  if (!kind) return null;
  const A = t.auction;
  const cancelled = kind === "cancelled";
  const note = cancelled ? String(auction.void_note || "").trim() : "";
  return (
    <div
      role="status"
      className={cn(
        "rounded-xl border p-4 text-start",
        cancelled ? "border-destructive/30 bg-destructive/10" : "border-border bg-muted/40",
        className
      )}
    >
      <p className={cn("flex items-center gap-2 font-bold", cancelled ? "text-destructive" : "text-foreground")}>
        <Ban className="h-4 w-4 shrink-0" aria-hidden="true" />
        {cancelled ? A.voidedCancelledTitle : A.voidedNoWinnerTitle}
      </p>
      <p className="mt-1.5 text-sm text-muted-foreground">{cancelled ? A.voidedCancelledBody : A.voidedNoWinnerBody}</p>
      {note && (
        <p className="mt-2 text-sm text-foreground break-words">
          <span className="font-semibold">{A.voidedNote}:</span> {note}
        </p>
      )}
      <Link to="/wallet" className="mt-3 inline-flex items-center gap-1.5 text-sm font-semibold text-primary hover:underline">
        <Wallet className="h-4 w-4" aria-hidden="true" /> {A.viewWallet}
      </Link>
    </div>
  );
}
