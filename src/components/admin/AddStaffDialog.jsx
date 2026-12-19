import React, { useEffect, useState } from "react";
import { CheckCircle2, Copy, Eye, EyeOff, RefreshCw, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { base44 } from "@/api/base44Client";
import { useI18n } from "@/lib/i18n";
import { cleanEmail } from "@/lib/cleanEmail";
import { generatePassword } from "@/components/admin/SetPasswordDialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import SelectField from "@/components/ui/select-field";
import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogForm, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";

const MIN = 8;
const MAX = 72;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const selectCls = "w-full mt-1 h-10 rounded-md border border-input bg-background px-3 text-sm";
const EMPTY = { full_name: "", email: "", role: "", password: "", force_change: true };

/**
 * Super admin: add a staff member by hand. The account works straight away:
 * no email is sent and nothing needs verifying (addStaff on the server).
 * The sign-in details are shown once at the end, for the admin to pass on.
 */
export default function AddStaffDialog({ open, onOpenChange, roles, onAdded }) {
  const { t } = useI18n();
  const a = t.admin.staff.add;
  const [form, setForm] = useState(EMPTY);
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null); // { name, email, password, force_change }

  // Every opening starts clean, and closing forgets the password.
  useEffect(() => {
    if (!open) {
      setForm(EMPTY);
      setShow(false);
      setDone(null);
    }
  }, [open]);

  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const email = form.email.trim().toLowerCase();
  const passwordError =
    form.password.length > 0 && form.password.length < MIN ? a.errors.password_too_short
      : form.password && form.password.trim().toLowerCase() === email ? a.errors.password_is_email
        : "";
  const valid = form.full_name.trim().length >= 2 && EMAIL_RE.test(email) && form.role
    && form.password.length >= MIN && form.password.length <= MAX && !passwordError;
  const roleInfo = roles.find((r) => r.slug === form.role)?.description;
  const signInUrl = `${window.location.origin}/admin`;

  const generate = () => {
    setForm({ ...form, password: generatePassword(14) });
    setShow(true);
  };

  const copy = async (text, message) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(message);
    } catch {
      toast.error(a.copyFailed);
    }
  };

  const save = async () => {
    if (!valid || busy) return;
    setBusy(true);
    try {
      const res = await base44.functions.invoke("addStaff", {
        full_name: form.full_name.trim(),
        email,
        role: form.role,
        password: form.password,
        force_change: form.force_change,
      });
      const code = res.data?.error;
      if (code) {
        toast.error(a.errors[code] || code);
        return;
      }
      setDone({ name: form.full_name.trim(), email, password: form.password, force_change: form.force_change, converted: !!res.data?.converted });
      onAdded?.();
    } catch (e) {
      toast.error(e.message || "Error");
    } finally {
      setBusy(false);
    }
  };

  const details = done ? `${a.signInAt}: ${signInUrl}\n${a.email}: ${done.email}\n${a.password}: ${done.password}` : "";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        {done ? (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2"><CheckCircle2 className="w-4 h-4 text-success" />{a.doneTitle}</DialogTitle>
              <DialogDescription>{done.converted ? a.doneConverted : a.doneHint}</DialogDescription>
            </DialogHeader>
            <div className="rounded-xl border border-border bg-muted/40 p-4 space-y-2 text-sm">
              <p className="font-medium">{done.name}</p>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5">
                <dt className="text-muted-foreground">{a.signInAt}</dt>
                <dd className="font-mono break-all">{signInUrl}</dd>
                <dt className="text-muted-foreground">{a.email}</dt>
                <dd className="font-mono break-all">{done.email}</dd>
                <dt className="text-muted-foreground">{a.password}</dt>
                <dd className="font-mono break-all">{done.password}</dd>
              </dl>
            </div>
            <p className="text-xs text-muted-foreground">{done.force_change ? a.doneForce : a.doneNoForce}</p>
            <DialogFooter>
              <Button type="button" variant="outline" className="gap-1.5" onClick={() => copy(details, a.copied)}>
                <Copy className="w-4 h-4" />{a.copyDetails}
              </Button>
              <DialogClose asChild><Button type="button">{a.close}</Button></DialogClose>
            </DialogFooter>
          </>
        ) : (
          <DialogForm onSubmit={(e) => { e.preventDefault(); save(); }}>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2"><UserPlus className="w-4 h-4" />{a.title}</DialogTitle>
              <DialogDescription>{a.hint}</DialogDescription>
            </DialogHeader>
            <div className="grid gap-4">
              <div>
                <Label htmlFor="add-staff-name">{a.fullName}</Label>
                <Input id="add-staff-name" required maxLength={100} autoComplete="off" value={form.full_name} onChange={set("full_name")} className="mt-1" />
              </div>
              <div>
                <Label htmlFor="add-staff-email">{a.email}</Label>
                <Input id="add-staff-email" type="email" required maxLength={254} autoComplete="off" value={form.email} onChange={(e) => setForm({ ...form, email: cleanEmail(e.target.value) })} className="mt-1" />
                <p className="text-xs text-muted-foreground mt-1">{a.emailHint}</p>
              </div>
              <div>
                <Label htmlFor="add-staff-role">{a.role}</Label>
                <SelectField id="add-staff-role" value={form.role} onChange={set("role")} className={selectCls}>
                  <option value="">{t.admin.staff.chooseRole}</option>
                  {roles.map((r) => <option key={r.id} value={r.slug}>{r.name}</option>)}
                </SelectField>
                {roleInfo && <p className="text-xs text-muted-foreground mt-1">{roleInfo}</p>}
              </div>
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor="add-staff-password">{a.password}</Label>
                  <button type="button" onClick={generate} className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
                    <RefreshCw className="w-3 h-3" />{a.generate}
                  </button>
                </div>
                <div className="relative">
                  <Input
                    id="add-staff-password"
                    type={show ? "text" : "password"}
                    autoComplete="new-password"
                    maxLength={MAX}
                    value={form.password}
                    onChange={set("password")}
                    className="pe-10 font-mono"
                  />
                  <Button
                    type="button" variant="ghost" size="icon" className="absolute inset-y-0 end-1 my-auto h-8 w-8"
                    onClick={() => setShow((v) => !v)} aria-label={show ? a.hide : a.show}
                  >
                    {show ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </Button>
                </div>
                <p className={passwordError ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>{passwordError || a.passwordRule}</p>
              </div>
              <label className="flex items-start gap-2.5 text-sm cursor-pointer">
                <Checkbox checked={form.force_change} onCheckedChange={(v) => setForm({ ...form, force_change: v === true })} className="mt-0.5" />
                <span>
                  {a.forceChange}
                  <span className="block text-xs text-muted-foreground">{a.forceChangeHint}</span>
                </span>
              </label>
            </div>
            <DialogFooter>
              <DialogClose asChild><Button type="button" variant="outline">{t.admin.cancel}</Button></DialogClose>
              <Button type="submit" disabled={busy || !valid}>{busy ? a.adding : a.submit}</Button>
            </DialogFooter>
          </DialogForm>
        )}
      </DialogContent>
    </Dialog>
  );
}
