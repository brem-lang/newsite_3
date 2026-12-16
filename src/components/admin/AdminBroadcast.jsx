import React, { useEffect, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { BadgeCheck, Bell, Gavel, Mail, MessageCircle, Search, Send, Trophy, Users } from "lucide-react";
import { toast } from "sonner";
import { adminLookups, useAdminAuctions, warmAdmin } from "@/lib/queries/admin";
import { broadcastMembersQuery, useBroadcastMembers, useSendBroadcast } from "@/lib/queries/broadcast";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import SelectField from "@/components/ui/select-field";

const NONE = [];
const LIST_LIMIT = 100;
const CLOSED = ["ended", "voided", "voiding"];
const EMPTY = { segment: "all", auctionId: "", subject: "", body: "" };

/** Route loader: the verified members and the auctions. */
export const prefetch = (qc) => warmAdmin(qc, broadcastMembersQuery(), adminLookups.auctions());

/** Admin → Broadcast: one in-app message to many verified members. Email opens Admin → Emails. */
export default function AdminBroadcast() {
  const { t, format } = useI18n();
  const b = t.admin.broadcast;
  const navigate = useNavigate();
  const askConfirm = useConfirm();
  const { data: members = NONE, isPending, error, refetch } = useBroadcastMembers();
  const { data: auctions } = useAdminAuctions();
  const broadcast = useSendBroadcast();
  const [form, setForm] = useState(EMPTY);
  const [progress, setProgress] = useState(null);
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const busy = broadcast.isPending;

  // Sending runs in this tab, so closing it would stop the broadcast half-way.
  useEffect(() => {
    if (!busy) return undefined;
    const warn = (e) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [busy]);

  // Only auctions that are still running can be messaged; closed ones are hidden.
  const activeAuctions = useMemo(() => auctions.filter((a) => !CLOSED.includes(a.status) && !a.is_test), [auctions]);

  const segments = useMemo(() => {
    const only = (ids) => { const wanted = new Set(ids); return members.filter((u) => wanted.has(u.id)); };
    return {
      all: members,
      winners: only(auctions.map((a) => a.winner_id).filter(Boolean)),
      auction: only(auctions.find((a) => a.id === form.auctionId)?.subscriber_ids || NONE),
    };
  }, [members, auctions, form.auctionId]);
  const recipients = segments[form.segment];

  const subject = form.subject.trim();
  const body = form.body.trim();
  const count = recipients.length;
  const people = format(count === 1 ? b.memberOne : b.memberMany, { count });
  const blocked = isPending || error ? null
    : form.segment === "auction" && !form.auctionId ? b.needAuction
      : !count ? b.noRecipients
        : !subject || !body ? b.needMessage : null;

  const send = async () => {

    const ok = await askConfirm({
      title: format(b.confirmTitle, { people }),
      description: format(b.confirmDesc, { subject }),
      confirmLabel: b.send,
    });
    if (!ok) return;
    setProgress(null);
    try {
      const { sent, failed } = await broadcast.mutateAsync({
        recipients, subject, body,
        onProgress: (done, total) => setProgress({ done, total }),
      });
      if (!sent) return toast.error(b.noneSent);
      if (failed) toast.warning(format(b.partlySent, { sent, failed }));
      else toast.success(b.sent.replace("{count}", sent));
      set({ subject: "", body: "" });
    } catch (e) {
      toast.error(e.message || b.noneSent);
    }
  };

  return (
    <div className="grid gap-4 admin-fit lg:grid-rows-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_340px] xl:grid-cols-[minmax(0,1fr)_400px]">
      <section className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border border-border bg-card">
        <fieldset disabled={busy} className="flex min-h-0 min-w-0 flex-1 flex-col gap-5 overflow-y-auto p-4 sm:p-5">
          <div role="group" aria-label={b.channel} className="space-y-2">
            <p className="text-sm font-medium">{b.channel}</p>
            <div className="grid grid-cols-3 gap-2">
              <ChannelButton icon={Bell} label={b.inapp} active />
              <ChannelButton icon={Mail} label={b.email} onClick={() => navigate({ to: "/admin/$section", params: { section: "templates" } })} />
              <ChannelButton icon={MessageCircle} label={b.whatsapp} badge={b.unavailable} disabled />
            </div>
            <p className="text-xs text-muted-foreground">{b.emailHint}</p>
          </div>

          <div role="group" aria-label={b.audience} className="space-y-2">
            <p className="text-sm font-medium">{b.audience}</p>
            <div className="grid gap-2 sm:grid-cols-3">
              <AudienceCard icon={Users} label={b.all} hint={b.allHint} count={isPending || error ? null : segments.all.length} active={form.segment === "all"} onClick={() => set({ segment: "all" })} />
              <AudienceCard icon={Trophy} label={b.winners} hint={b.winnersHint} count={isPending || error ? null : segments.winners.length} active={form.segment === "winners"} onClick={() => set({ segment: "winners" })} />
              <AudienceCard icon={Gavel} label={b.auction} hint={b.auctionHint} count={isPending || error || !form.auctionId ? null : segments.auction.length} active={form.segment === "auction"} onClick={() => set({ segment: "auction" })} />
            </div>
            {form.segment === "auction" && (
              <SelectField value={form.auctionId} onChange={(e) => set({ auctionId: e.target.value })} disabled={busy} aria-label={b.selectAuction} className="h-9 w-full">
                <option value="">{b.selectAuction}</option>
                {activeAuctions.map((a) => <option key={a.id} value={a.id}>{a.title}</option>)}
              </SelectField>
            )}
          </div>

          <div className="space-y-2">
            <Label htmlFor="broadcast-subject">{b.subject}</Label>
            <Input id="broadcast-subject" value={form.subject} maxLength={120} onChange={(e) => set({ subject: e.target.value })} placeholder={b.subjectPlaceholder} className="h-9 rounded-lg" />
          </div>
          <div className="flex min-h-[200px] flex-1 flex-col gap-2">
            <Label htmlFor="broadcast-body">{b.body}</Label>
            <Textarea id="broadcast-body" value={form.body} onChange={(e) => set({ body: e.target.value })} placeholder={b.bodyPlaceholder} className="flex-1 resize-none rounded-lg" />
          </div>
        </fieldset>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3 sm:px-5">
          <p role="status" className="min-w-0 text-xs text-muted-foreground">
            {busy ? (progress ? format(b.progress, progress) : b.sending) : blocked || (isPending || error ? "" : format(b.ready, { people }))}
          </p>
          <Button size="sm" onClick={send} disabled={busy || isPending || !!error || !!blocked} className="ms-auto gap-1.5 px-4">
            <Send className="h-3.5 w-3.5" aria-hidden="true" /> {busy ? b.sending : b.send}
          </Button>
        </div>
      </section>

      <div className="flex min-h-0 min-w-0 flex-col gap-4">
        <section className="flex min-h-0 shrink-0 flex-col rounded-2xl border border-border bg-card p-4">
          <h3 className="mb-3 text-sm font-medium">{b.preview}</h3>
          <Preview subject={subject || b.subjectPlaceholder} body={body || b.bodyPlaceholder} b={b} />
        </section>
        <Recipients people={recipients} loading={isPending} error={error} onRetry={refetch} b={b} format={format} />
      </div>
    </div>
  );
}

function ChannelButton({ icon: Icon, label, badge, active = false, ...props }) {
  return (
    <button
      type="button" aria-pressed={active} {...props}
      className={cn(
        "flex min-h-9 flex-wrap items-center justify-center gap-x-2 rounded-lg border px-2 py-1.5 text-sm font-medium transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
        active ? "border-accent bg-accent/10 text-accent" : "border-border enabled:hover:bg-secondary/60",
        badge && "cursor-not-allowed border-dashed text-muted-foreground",
      )}
    >
      <Icon className="h-4 w-4 shrink-0" aria-hidden="true" /> {label}
      {badge && <span className="rounded-full bg-secondary px-2 py-0.5 text-[11px]">{badge}</span>}
    </button>
  );
}

function AudienceCard({ icon: Icon, label, hint, count, active, onClick }) {
  return (
    <button
      type="button" aria-pressed={active} onClick={onClick}
      className={cn(
        "flex flex-col rounded-xl border p-3 text-start transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
        active ? "border-accent bg-accent/10" : "border-border hover:bg-secondary/60",
      )}
    >
      <span className="flex w-full items-center gap-2">
        <Icon className={cn("h-4 w-4 shrink-0", active ? "text-accent" : "text-muted-foreground")} aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{label}</span>
        <span className="text-sm font-semibold tabular-nums">{count ?? "—"}</span>
      </span>
      <span className="mt-1 block text-xs text-muted-foreground">{hint}</span>
    </button>
  );
}

/** Roughly what members get: a row in their bell. */
function Preview({ subject, body, b }) {
  return (
    <div className="rounded-lg border border-border bg-background px-4 py-3">
      <p className="break-words text-sm font-medium">{subject}</p>
      <p className="mt-0.5 line-clamp-3 break-words text-xs text-muted-foreground">{body}</p>
      <p className="mt-1 text-[11px] text-muted-foreground">{b.justNow}</p>
    </div>
  );
}

function Recipients({ people, loading, error, onRetry, b, format }) {
  const [query, setQuery] = useState("");
  const term = query.trim().toLowerCase();
  const found = term ? people.filter((u) => `${u.full_name || ""} ${u.email || ""}`.toLowerCase().includes(term)) : people;
  return (
    <section className="flex min-h-64 flex-1 flex-col overflow-hidden rounded-2xl border border-border bg-card lg:min-h-0">
      <div className="space-y-3 border-b border-border p-4">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-medium">{b.recipients}</h3>
          {!loading && !error && <span className="text-sm font-semibold tabular-nums">{people.length}</span>}
        </div>
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <BadgeCheck className="h-4 w-4 shrink-0 text-success" aria-hidden="true" /> {b.verifiedOnly}
        </p>
        <div className="relative">
          <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={b.search} aria-label={b.search} className="h-9 rounded-lg ps-9" />
        </div>
      </div>
      <div className="max-h-80 min-h-0 flex-1 overflow-y-auto lg:max-h-none">
        {error ? (
          <div className="p-6 text-center text-sm text-muted-foreground">
            <p className="mb-3">{b.loadError}</p>
            <Button variant="outline" size="sm" onClick={() => onRetry()}>{b.retry}</Button>
          </div>
        ) : loading ? null : !found.length ? (
          <p className="p-6 text-center text-sm text-muted-foreground">{term ? b.noMatch : b.noRecipients}</p>
        ) : (
          <ul className="divide-y divide-border/60">
            {found.slice(0, LIST_LIMIT).map((u) => (
              <li key={u.id} className="px-4 py-2">
                <p className="truncate text-sm font-medium">{u.full_name || u.email}</p>
                {u.full_name && u.email && <p className="truncate text-xs text-muted-foreground">{u.email}</p>}
              </li>
            ))}
            {found.length > LIST_LIMIT && <li className="px-4 py-3 text-center text-xs text-muted-foreground">{format(b.more, { count: found.length - LIST_LIMIT })}</li>}
          </ul>
        )}
      </div>
    </section>
  );
}
