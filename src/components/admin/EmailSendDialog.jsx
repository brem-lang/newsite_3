import React, { useMemo, useState } from "react";
import { CalendarClock, Info, Send, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { useAdminAuctionMap, useAdminAuctions } from "@/lib/queries/admin";
import { useEmailAudience, useSendCampaign } from "@/lib/queries/emails";
import { designProblems } from "@/lib/emailBlocks";
import { AUDIENCES } from "@/lib/emailAudiences";
import { Button } from "@/components/ui/button";
import { DateTimePicker, fromLocalInput } from "@/components/ui/date-time-picker";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import SelectField from "@/components/ui/select-field";

const members = (n) => `${n.toLocaleString()} ${n === 1 ? "member" : "members"}`;

function duration(minutes) {
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} h${rest ? ` ${rest} min` : ""}`;
}

/** Sends one saved announcement: who gets it, and now or later. */
export default function EmailSendDialog({ email, onClose, onSent }) {
  const { data: auctions } = useAdminAuctions();
  const auctionMap = useAdminAuctionMap();
  const send = useSendCampaign();
  // Names this send, so pressing the button twice can't send it twice.
  const [sendId] = useState(() => crypto.randomUUID());
  const [audience, setAudience] = useState("all");
  const [auctionId, setAuctionId] = useState("");
  const [later, setLater] = useState(false);
  const [time, setTime] = useState("");

  const target = { audience, auctionId: audience === "auction" ? auctionId : null };
  const reach = useEmailAudience(target);
  const count = reach.data?.count;
  const problems = useMemo(
    () => designProblems(email, { siteUrl: window.location.origin, auctions: auctionMap }),
    [email, auctionMap],
  );
  const ready = !problems.length && count !== undefined && !reach.error && (later ? !!time : count > 0);

  const submit = async () => {
    const scheduledAt = later ? fromLocalInput(time) : null;
    if (scheduledAt && new Date(scheduledAt) <= new Date()) return toast.error("Pick a time in the future");
    try {
      await send.mutateAsync({ id: sendId, email, ...target, scheduledAt });
      toast.success(scheduledAt ? "Email scheduled" : "Sending started. You can close this page.");
      onSent();
    } catch (e) { toast.error(e.message || "This email could not be sent"); }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !send.isPending) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Send "{email.name}"</DialogTitle>
          <DialogDescription>Goes only to verified members who turned on offers and news.</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {problems.length > 0 && (
            <div className="rounded-lg border border-warning/25 bg-warning/10 px-3 py-2 text-xs text-warning">
              <p className="flex items-center gap-1.5 font-semibold"><TriangleAlert className="h-3.5 w-3.5" aria-hidden="true" /> Fix this email first</p>
              <ul className="mt-1 list-disc space-y-0.5 ps-5">{problems.map((p) => <li key={p}>{p}</li>)}</ul>
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="send-audience">Send to</Label>
            <SelectField id="send-audience" value={audience} onChange={(e) => setAudience(e.target.value)} className="h-9 w-full">
              {Object.entries(AUDIENCES).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </SelectField>
          </div>

          {audience === "auction" && (
            <div className="space-y-1.5">
              <Label htmlFor="send-auction">Auction</Label>
              <SelectField id="send-auction" value={auctionId} onChange={(e) => setAuctionId(e.target.value)} className="h-9 w-full">
                <option value="">Choose an auction</option>
                {auctions.filter((a) => !a.is_test).map((a) => <option key={a.id} value={a.id}>{a.title}</option>)}
              </SelectField>
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="send-when">When</Label>
            <div className="grid gap-2 sm:grid-cols-2">
              <SelectField id="send-when" value={later ? "later" : "now"} onChange={(e) => setLater(e.target.value === "later")} className="h-9 w-full">
                <option value="now">Now</option>
                <option value="later">At a set time</option>
              </SelectField>
              {later && <DateTimePicker value={time} onChange={setTime} disablePast defaultTime="09:00" clearable={false} triggerClassName="h-9" />}
            </div>
          </div>

          <p role="status" className="flex items-start gap-2 rounded-lg border border-border bg-secondary/30 px-3 py-2 text-xs text-muted-foreground">
            <Info className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              {reach.error ? reach.error.message
                : audience === "auction" && !auctionId ? "Choose an auction to see how many members this reaches."
                  : count === undefined ? "Counting members…"
                    : !count ? "Nobody in this group has turned on offers and news yet."
                      : `${members(count)} would get this now. Sending takes about ${duration(Math.ceil(count / reach.data.per_minute))}.`}
              {later && count !== undefined && " The list is made when sending starts."}
            </span>
          </p>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={send.isPending}>Cancel</Button>
          <Button onClick={submit} disabled={!ready || send.isPending}>
            {later ? <CalendarClock className="h-4 w-4" aria-hidden="true" /> : <Send className="h-4 w-4" aria-hidden="true" />}
            {send.isPending ? "Please wait…" : later ? "Schedule" : count ? `Send to ${members(count)}` : "Send"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
