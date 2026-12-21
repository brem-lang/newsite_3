import React, { useState } from "react";
import { Eye, EyeOff, KeyRound, Loader2, LogOut } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { useI18n } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import PasswordRules from "@/components/auth/PasswordRules";
import { PASSWORD_MAX, passwordProblem } from "@/lib/passwordRule";

/**
 * Shown instead of the admin panel while a staff member still has a password
 * a super admin set (when they were added, or with Set password). The server
 * and the database refuse every staff action until it's replaced, so this
 * screen is the only way on, not just a reminder.
 */
export default function ForcePasswordChange({ onDone, onSignOut }) {
  const { t, dir } = useI18n();
  const f = t.admin.staff.firstSignIn;
  const [form, setForm] = useState({ current: "", next: "", confirm: "" });
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const mismatch = form.confirm.length > 0 && form.confirm !== form.next;
  const valid = form.current && !passwordProblem(form.next) && form.confirm === form.next;

  const submit = async (e) => {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await base44.functions.invoke("changeOwnPassword", {
        current_password: form.current,
        new_password: form.next,
      });
      const code = res.data?.error;
      if (code) {
        setError(f.errors[code] || t.authp.pwErrors[code] || code);
        return;
      }
      setForm({ current: "", next: "", confirm: "" });
      await onDone?.();
    } catch (err) {
      setError(err?.message || f.errors.generic);
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    try {
      await base44.adminAuth.logout();
    } finally {
      onSignOut?.();
    }
  };

  const type = show ? "text" : "password";

  return (
    <div className="min-h-screen grid place-items-center bg-muted/30 px-4" dir={dir}>
      <div className="w-full max-w-sm space-y-6">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-primary text-primary-foreground grid place-items-center shrink-0">
            <KeyRound className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <p className="font-heading font-semibold">{f.title}</p>
            <p className="text-xs text-muted-foreground">{f.subtitle}</p>
          </div>
        </div>

        <form onSubmit={submit} noValidate className="rounded-2xl border border-border bg-card p-5 space-y-4">
          <div className="space-y-2">
            <Label htmlFor="fpc-current">{f.current}</Label>
            <Input id="fpc-current" type={type} autoComplete="current-password" value={form.current} onChange={set("current")} />
            <p className="text-[11px] text-muted-foreground">{f.currentHint}</p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="fpc-next">{f.next}</Label>
            <Input id="fpc-next" aria-describedby="fpc-rules" type={type} autoComplete="new-password" maxLength={PASSWORD_MAX} value={form.next} onChange={set("next")} />
            <PasswordRules id="fpc-rules" password={form.next} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="fpc-confirm">{f.confirm}</Label>
            <Input id="fpc-confirm" type={type} autoComplete="new-password" maxLength={PASSWORD_MAX} value={form.confirm} onChange={set("confirm")} />
            {mismatch && <p className="text-[11px] text-destructive">{f.mismatch}</p>}
          </div>

          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}

          <div className="flex items-center justify-between gap-2">
            <Button type="button" variant="ghost" size="sm" className="gap-1.5 text-xs" aria-pressed={show} onClick={() => setShow((v) => !v)}>
              {show ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              {show ? f.hide : f.show}
            </Button>
            <Button type="submit" disabled={!valid || busy} className="gap-1.5">
              {busy && <Loader2 className="w-4 h-4 animate-spin" />}
              {f.save}
            </Button>
          </div>
        </form>

        <button type="button" onClick={signOut} className="mx-auto flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground">
          <LogOut className="w-3.5 h-3.5" />{f.signOut}
        </button>
      </div>
    </div>
  );
}
