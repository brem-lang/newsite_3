import React from "react";
import { toast } from "sonner";
import { useCancelCampaign, useEmailCampaigns } from "@/lib/queries/emails";
import { AUDIENCES } from "@/lib/emailAudiences";
import { cn } from "@/lib/utils";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

const STATUS = {
  scheduled: { label: "Scheduled", className: "bg-accent/10 text-accent border-accent/30" },
  sending: { label: "Sending", className: "bg-warning/15 text-warning border-warning/30" },
  sent: { label: "Finished", className: "bg-success/15 text-success border-success/30" },
  cancelled: { label: "Cancelled", className: "bg-muted text-muted-foreground" },
};

const when = (c) => {
  if (c.status === "scheduled") return `Starts ${new Date(c.scheduled_at).toLocaleString()}`;
  return new Date(c.started_at || c.created_date).toLocaleString();
};

/** "120 sent, 2 failed, 30 waiting": only the parts that apply. */
function results(c) {
  if (c.status === "scheduled" || (c.status === "cancelled" && !c.started_at)) return "—";
  const left = c.status === "sending" ? c.total - c.sent - c.failed - c.skipped : 0;
  return [
    `${c.sent} sent`,
    c.failed && `${c.failed} failed`,
    c.skipped && `${c.skipped} skipped`,
    left > 0 && `${left} waiting`,
  ].filter(Boolean).join(", ");
}

/** Admin → Emails → Sent: announcements that were sent, are going out, or are scheduled. */
export default function EmailCampaigns({ search }) {
  const askConfirm = useConfirm();
  const { data: campaigns = [], isPending, error, refetch } = useEmailCampaigns();
  const cancel = useCancelCampaign();
  const shown = search
    ? campaigns.filter((c) => `${c.name} ${c.subject} ${c.auction_title || ""}`.toLowerCase().includes(search))
    : campaigns;

  const stop = async (c) => {
    const ok = await askConfirm({
      title: c.status === "scheduled" ? `Cancel "${c.name}"?` : `Stop sending "${c.name}"?`,
      description: c.status === "scheduled" ? "It won't be sent." : "Members who are still waiting won't get it. Emails already sent can't be taken back.",
      confirmLabel: c.status === "scheduled" ? "Cancel email" : "Stop sending",
      cancelLabel: "Keep it",
      destructive: true,
    });
    if (!ok) return;
    try {
      await cancel.mutateAsync(c);
      toast.success("Email cancelled");
    } catch (e) { toast.error(e.message || "Could not cancel this email"); }
  };

  if (isPending) return null;
  return (
    <div className="admin-table-card rounded-2xl border border-border bg-card overflow-hidden">
      <div className="admin-table-scroll">
        <table className="w-full text-sm">
          <thead>
            <tr>
              <th className="text-start">Email</th>
              <th className="text-start hidden md:table-cell">Sent to</th>
              <th className="text-start hidden sm:table-cell">When</th>
              <th className="text-start">Status</th>
              <th className="text-end">Actions</th>
            </tr>
          </thead>
          <tbody>
            {error ? (
              <tr>
                <td colSpan={5} className="p-10 text-center text-muted-foreground">
                  <p className="mb-3">Sent emails could not be loaded.</p>
                  <Button variant="outline" size="sm" onClick={() => refetch()}>Try again</Button>
                </td>
              </tr>
            ) : shown.length === 0 ? (
              <tr>
                <td colSpan={5} className="p-10 text-center text-muted-foreground">
                  {search ? "No emails match your search." : "Nothing sent yet. Choose Send next to an announcement."}
                </td>
              </tr>
            ) : shown.map((c) => (
              <tr key={c.id} className="hover:bg-secondary/30">
                <td className="max-w-[280px]">
                  <p className="truncate font-medium">{c.name}</p>
                  <p className="truncate text-xs text-muted-foreground">{c.subject}</p>
                </td>
                <td className="hidden md:table-cell max-w-[260px] truncate text-muted-foreground">
                  {c.audience === "auction" ? `Joined ${c.auction_title}` : AUDIENCES[c.audience]}
                </td>
                <td className="hidden sm:table-cell whitespace-nowrap text-muted-foreground">{when(c)}</td>
                <td>
                  <Badge variant="outline" className={cn("border", STATUS[c.status]?.className)}>{STATUS[c.status]?.label || c.status}</Badge>
                  <p className="mt-1 text-xs tabular-nums text-muted-foreground">{results(c)}</p>
                  {c.status === "sending" && c.last_error && <p className="mt-1 max-w-[260px] text-xs text-warning">{c.last_error}</p>}
                </td>
                <td className="text-end">
                  {(c.status === "scheduled" || c.status === "sending") && (
                    <Button variant="outline" size="sm" disabled={cancel.isPending} onClick={() => stop(c)} aria-label={`Cancel ${c.name}`}>Cancel</Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
