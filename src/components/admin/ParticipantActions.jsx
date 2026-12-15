import { useEffect, useState } from "react";
import { Bell, Mail, MessageCircle, MoreHorizontal, Pencil, Phone, SlidersHorizontal, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { base44 } from "@/api/base44Client";
import { useStaffCan } from "@/lib/queries/admin";
import { logAdminAction } from "@/lib/adminAudit";
import { isPhoneTaken, normalizePhone } from "@/lib/phone";
import { sendEmail, sendInApp, sendWhatsApp } from "@/lib/messaging";
import { useI18n } from "@/lib/i18n";
import EditUserDialog from "@/components/admin/EditUserDialog";
import PermissionsDialog from "@/components/admin/PermissionsDialog";
import { useConfirm, useDiscardGuard } from "@/components/admin/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogForm, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/** Row menu on the Participants page. Items follow the staff member's role. */
export function ParticipantMenu({ user, onAction }) {
  const { t } = useI18n();
  const can = useStaffCan();
  const p = t.admin.participants.menu;
  const canEdit = can("users.edit");
  const canMessage = can("messaging.send");
  const canDelete = can("users.delete");
  if (!canEdit && !canMessage && !canDelete) return null;
  const open = (action) => () => onAction({ action, user });
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="icon" variant="outline" className="h-8 w-8" aria-label={`${p.more}: ${user.email || user.id}`}><MoreHorizontal className="w-4 h-4" /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {canEdit && (
          <>
            <DropdownMenuItem onSelect={open("edit")}><Pencil className="w-4 h-4" />{p.edit}</DropdownMenuItem>
            <DropdownMenuItem onSelect={open("phone")}><Phone className="w-4 h-4" />{p.phone}</DropdownMenuItem>
            <DropdownMenuItem onSelect={open("permissions")}><SlidersHorizontal className="w-4 h-4" />{p.permissions}</DropdownMenuItem>
          </>
        )}
        {canMessage && <DropdownMenuItem onSelect={open("message")}><Mail className="w-4 h-4" />{p.message}</DropdownMenuItem>}
        {canDelete && (
          <>
            {(canEdit || canMessage) && <DropdownMenuSeparator />}
            <DropdownMenuItem onSelect={open("delete")} className="text-destructive focus:text-destructive"><Trash2 className="w-4 h-4" />{p.delete}</DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The dialogs behind ParticipantMenu. `current` is { action, user } or null. */
export default function ParticipantActions({ current, onClose, onSaved }) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const user = current?.user || null;
  const is = (action) => current?.action === action;
  const [busy, setBusy] = useState(false);
  const [phone, setPhone] = useState("");
  const [msg, setMsg] = useState({ subject: "", body: "" });
  const guard = useDiscardGuard(is("message"));
  const closeOn = (o) => { if (!o) onClose(); };

  useEffect(() => {
    if (!current) return;
    setPhone(current.user.phone || "");
    setMsg({ subject: "", body: "" });
    if (current.action === "delete") remove(current.user);
  }, [current]); // eslint-disable-line react-hooks/exhaustive-deps

  async function remove(u) {
    onClose();
    const sure = await confirm({
      title: t.admin.users.deleteConfirm, description: u.full_name ? `${u.full_name} (${u.email})` : u.email,
      confirmLabel: t.admin.delete, destructive: true,
    });
    if (!sure) return;
    try {
      const res = await base44.functions.invoke("deleteUser", { user_id: u.id });
      if (res.data?.error) throw new Error(res.data.error);
      logAdminAction("user.delete", { targetType: "profiles", targetId: u.id, details: u.email });
      toast.success(t.admin.users.deleted);
      onSaved?.();
    } catch (e) { toast.error(e.message || "Error"); }
  }

  const savePhone = async () => {
    // Empty clears the number; anything else needs a country code.
    const value = phone.trim() ? normalizePhone(phone) : null;
    if (phone.trim() && !value) { toast.error(t.account.profile.errPhone); return; }
    setBusy(true);
    try {
      await base44.entities.User.update(user.id, { phone: value });
      toast.success(t.admin.users.phoneSaved);
      onClose();
      onSaved?.();
    } catch (e) { toast.error(isPhoneTaken(e) ? t.account.profile.errPhoneTaken : e.message || "Error"); }
    finally { setBusy(false); }
  };

  const send = async (channel) => {
    if (!msg.subject.trim() || !msg.body.trim()) { toast.error(t.admin.participants.menu.needMessage); return; }
    setBusy(true);
    try {
      if (channel === "email") await sendEmail(user, msg.subject, msg.body);
      else if (channel === "inapp") await sendInApp(user, msg.subject, msg.body, "info");
      else await sendWhatsApp(user, msg.subject, msg.body);
      toast.success(channel === "whatsapp" ? t.admin.broadcast.waNote : t.admin.users.sent);
      onClose();
    } catch (e) { toast.error(e.message || "Error"); }
    finally { setBusy(false); }
  };

  return (
    <>
      <EditUserDialog user={is("edit") ? user : null} open={is("edit")} onOpenChange={closeOn} onSaved={onSaved} />
      <PermissionsDialog user={is("permissions") ? user : null} open={is("permissions")} onOpenChange={closeOn} onSaved={onSaved} />

      <Dialog open={is("phone")} onOpenChange={closeOn}>
        <DialogContent size="sm">
          <DialogForm onSubmit={(e) => { e.preventDefault(); savePhone(); }}>
            <DialogHeader><DialogTitle>{t.admin.users.editPhone}</DialogTitle></DialogHeader>
            <div>
              <Label htmlFor="participant-phone">{t.admin.users.phone}</Label>
              <Input id="participant-phone" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+63 9171234567" className="mt-1" />
            </div>
            <DialogFooter>
              <DialogClose asChild><Button variant="outline">{t.admin.cancel}</Button></DialogClose>
              <Button type="submit" disabled={busy}>{t.admin.users.savePhone}</Button>
            </DialogFooter>
          </DialogForm>
        </DialogContent>
      </Dialog>

      <Dialog open={is("message")} onOpenChange={guard.guard(closeOn)}>
        <DialogContent onChange={guard.markDirty}>
          <DialogHeader><DialogTitle className="flex items-center gap-2"><Mail className="w-4 h-4" />{t.admin.participants.menu.message}</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">{user?.full_name || user?.email}</p>
          <div className="grid gap-4">
            <div>
              <Label htmlFor="participant-subject">{t.admin.users.subject}</Label>
              <Input id="participant-subject" value={msg.subject} onChange={(e) => setMsg({ ...msg, subject: e.target.value })} className="mt-1" />
            </div>
            <div>
              <Label htmlFor="participant-message">{t.admin.users.message}</Label>
              <Textarea id="participant-message" value={msg.body} onChange={(e) => setMsg({ ...msg, body: e.target.value })} rows={5} className="mt-1" />
            </div>
          </div>
          <DialogFooter className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <Button variant="outline" className="gap-1.5" onClick={() => send("whatsapp")} disabled={busy}><MessageCircle className="w-4 h-4" />{t.admin.users.sendWhatsapp}</Button>
            <Button variant="outline" className="gap-1.5" onClick={() => send("inapp")} disabled={busy}><Bell className="w-4 h-4" />{t.admin.users.sendInapp}</Button>
            <Button className="gap-1.5" onClick={() => send("email")} disabled={busy}><Mail className="w-4 h-4" />{busy ? t.admin.users.sending : t.admin.users.send}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
