import React, { useState } from "react";
import { ChevronDown, Copy, Eye, Info, Pencil, Plus, Search, Send, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { adminLookups, useStaffCan, warmAdmin } from "@/lib/queries/admin";
import { emailCampaignsQuery, emailTemplatesQuery, useDeleteEmailTemplate, useEmailTemplates, useSaveEmailTemplate } from "@/lib/queries/emails";
import { STARTERS } from "@/lib/emailBlocks";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import EmailCampaigns from "@/components/admin/EmailCampaigns";
import EmailEditor from "@/components/admin/EmailEditor";
import EmailSendDialog from "@/components/admin/EmailSendDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

const NONE = [];

/** Route loader: the saved designs, what was sent, and the auctions that auction cards show. */
export const prefetch = (qc) => warmAdmin(qc, emailTemplatesQuery(), emailCampaignsQuery(), adminLookups.auctions());

const NOTICE = {
  announcement: "Announcements go only to verified members who turned on offers and news in their account.",
  sent: "Emails go out a few at a time, so you can close this page. Skipped means the member unsubscribed or is no longer verified.",
  account: "Changes here are saved as drafts. Members still get the current emails until publishing is available.",
};

/** Admin → Emails: the saved designs and what was sent; opening a design replaces the list with the editor. */
export default function AdminEmails() {
  const askConfirm = useConfirm();
  const can = useStaffCan();
  const { data: items = NONE, isPending, error, refetch } = useEmailTemplates();
  const save = useSaveEmailTemplate();
  const remove = useDeleteEmailTemplate();
  const [kind, setKind] = useState("announcement");
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState(null);
  const [sending, setSending] = useState(null);

  const sendDialog = sending && (
    <EmailSendDialog
      email={sending}
      onClose={() => setSending(null)}
      onSent={() => { setSending(null); setEditing(null); setQuery(""); setKind("sent"); }}
    />
  );

  if (editing) {
    return (
      <>
        <EmailEditor
          initial={editing}
          readOnly={editing.kind === "account" && !can("system.manage")}
          onClose={() => setEditing(null)}
          onSend={setSending}
        />
        {sendDialog}
      </>
    );
  }

  const ofKind = items.filter((it) => it.kind === kind);
  const term = query.trim().toLowerCase();
  const shown = term ? ofKind.filter((it) => `${it.name} ${it.subject}`.toLowerCase().includes(term)) : ofKind;
  const canEdit = kind === "announcement" || can("system.manage");

  const duplicate = async (it) => {
    try {
      await save.mutateAsync({ ...it, id: null, name: `${it.name} (copy)`.slice(0, 120) });
      toast.success("Copy created");
    } catch (e) { toast.error(e.message || "Could not copy this email"); }
  };

  const handleDelete = async (it) => {
    const ok = await askConfirm({ title: `Delete "${it.name}"?`, description: "This can't be undone.", confirmLabel: "Delete", destructive: true });
    if (!ok) return;
    try {
      await remove.mutateAsync(it);
      toast.success("Email deleted");
    } catch (e) { toast.error(e.message || "Could not delete this email"); }
  };

  return (
    // admin-fill / admin-table-card: the table fills the visible height (src/styles.css).
    <div className="space-y-4 admin-fill">
      <div className="admin-page-header flex flex-wrap items-center gap-3">
        <Tabs value={kind} onValueChange={setKind}>
          <TabsList>
            <TabsTrigger value="announcement">Announcements</TabsTrigger>
            <TabsTrigger value="sent">Sent</TabsTrigger>
            <TabsTrigger value="account">Account emails</TabsTrigger>
          </TabsList>
        </Tabs>
        <div className="relative flex-1 min-w-[200px] max-w-sm">
          <Search className="absolute start-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search…" aria-label="Search emails" className="h-9 rounded-lg ps-9" />
        </div>
        {kind === "announcement" && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" className="ms-auto gap-1.5 px-4 text-xs">
                <Plus className="w-3.5 h-3.5" /> New email <ChevronDown className="w-3.5 h-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {STARTERS.map((s) => (
                <DropdownMenuItem key={s.id} onSelect={() => setEditing(s.create())}>
                  <s.icon className="w-4 h-4" /> {s.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      <p className="flex items-start gap-2 rounded-lg border border-border bg-secondary/30 px-3 py-2 text-xs text-muted-foreground">
        <Info className="w-4 h-4 shrink-0" aria-hidden="true" /> {NOTICE[kind]}
      </p>

      {sendDialog}
      {kind === "sent" ? <EmailCampaigns search={term} /> : isPending ? null : (
        <div className="admin-table-card rounded-2xl border border-border bg-card overflow-hidden">
          <div className="admin-table-scroll">
            <table className="w-full text-sm">
              <thead>
                <tr>
                  <th className="text-start">Name</th>
                  <th className="text-start hidden sm:table-cell">Subject</th>
                  <th className="text-start hidden md:table-cell">Last changed</th>
                  <th className="text-end">Actions</th>
                </tr>
              </thead>
              <tbody>
                {error ? (
                  <tr>
                    <td colSpan={4} className="p-10 text-center text-muted-foreground">
                      <p className="mb-3">Emails could not be loaded.</p>
                      <Button variant="outline" size="sm" onClick={() => refetch()}>Try again</Button>
                    </td>
                  </tr>
                ) : shown.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="p-10 text-center text-muted-foreground">
                      {term ? "No emails match your search." : "No emails yet. Choose New email to start."}
                    </td>
                  </tr>
                ) : shown.map((it) => (
                  <tr key={it.id} className="hover:bg-secondary/30">
                    <td className="max-w-[260px]">
                      <button type="button" onClick={() => setEditing(it)} className="block max-w-full truncate text-start font-medium hover:text-accent hover:underline">
                        {it.name}
                      </button>
                    </td>
                    <td className="text-muted-foreground hidden sm:table-cell max-w-[360px] truncate">{it.subject || "—"}</td>
                    <td className="text-muted-foreground hidden md:table-cell whitespace-nowrap">{new Date(it.updated_date).toLocaleString()}</td>
                    <td>
                      <div className="flex justify-end gap-1">
                        <Button variant="ghost" size="iconSm" onClick={() => setEditing(it)} aria-label={canEdit ? `Edit ${it.name}` : `View ${it.name}`}>
                          {canEdit ? <Pencil className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </Button>
                        {kind === "announcement" && (
                          <>
                            <Button variant="ghost" size="iconSm" onClick={() => setSending(it)} aria-label={`Send ${it.name} to members`} title="Send to members">
                              <Send className="w-4 h-4" />
                            </Button>
                            <Button variant="ghost" size="iconSm" disabled={save.isPending} onClick={() => duplicate(it)} aria-label={`Duplicate ${it.name}`}>
                              <Copy className="w-4 h-4" />
                            </Button>
                            <Button variant="ghost" size="iconSm" onClick={() => handleDelete(it)} className="text-destructive" aria-label={`Delete ${it.name}`}>
                              <Trash2 className="w-4 h-4" />
                            </Button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
