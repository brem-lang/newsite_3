import React, { useEffect, useState } from "react";
import { Copy, Eye, EyeOff, KeyRound, RefreshCw } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogClose, DialogForm } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { toast } from "sonner";
import PasswordRules from "@/components/auth/PasswordRules";
import { useI18n } from "@/lib/i18n";
import { PASSWORD_MAX, generatePassword, passwordProblem } from "@/lib/passwordRule";

/**
 * Admin: set a member's password directly (setUserPassword on the server),
 * for someone who can't receive the reset email. The member is told by an
 * in-app notification; the admin passes the new password on themselves.
 */
export default function SetPasswordDialog({ user, open, onOpenChange, staff = false, onSaved }) {
  const { t } = useI18n();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [forceChange, setForceChange] = useState(true);

  useEffect(() => {
    if (open) {
      setPassword("");
      setConfirm("");
      setShow(false);
      setForceChange(true);
    }
  }, [open]);

  if (!user) return null;
  const name = user.full_name || user.email || "";
  const mismatch = confirm.length > 0 && confirm !== password;
  const valid = !passwordProblem(password, user.email || "") && confirm === password;

  const generate = () => {
    const next = generatePassword();
    setPassword(next);
    setConfirm(next);
    setShow(true);
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(password);
      toast.success("Password copied");
    } catch {
      toast.error("Couldn't copy, select it and copy it yourself");
    }
  };

  const save = async () => {
    if (!valid || busy) return;
    setBusy(true);
    try {
      const res = await base44.functions.invoke("setUserPassword", { user_id: user.id, password, ...(staff ? { force_change: forceChange } : {}) });
      if (res.data?.error) {
        toast.error(t.authp.pwErrors[res.data.error] || res.data.error);
        return;
      }
      toast.success(`New password set for ${name}`);
      onSaved?.();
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
        <DialogForm onSubmit={(e) => { e.preventDefault(); save(); }}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <KeyRound className="w-4 h-4" /> Set password
            </DialogTitle>
          </DialogHeader>
          <div className="grid gap-4">
            <p className="text-sm text-muted-foreground">
              Choose a new password for <span className="font-semibold text-foreground">{name}</span>. Their old
              password stops working right away. They get an in-app notice; pass the new password on to them
              yourself.
            </p>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="set-pw-new">New password</Label>
                <button
                  type="button"
                  onClick={generate}
                  className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                >
                  <RefreshCw className="w-3 h-3" /> Generate
                </button>
              </div>
              <div className="relative">
                <Input
                  id="set-pw-new"
                  type={show ? "text" : "password"}
                  autoComplete="new-password"
                  aria-describedby="set-pw-rules"
                  value={password}
                  maxLength={PASSWORD_MAX}
                  onChange={(e) => setPassword(e.target.value)}
                  className="pe-20 font-mono"
                />
                <div className="absolute inset-y-0 end-1 flex items-center gap-0.5">
                  {password ? (
                    <Button type="button" variant="ghost" size="icon" className="h-8 w-8" onClick={copy} aria-label="Copy password">
                      <Copy className="w-4 h-4" />
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8"
                    onClick={() => setShow((v) => !v)}
                    aria-label={show ? "Hide password" : "Show password"}
                  >
                    {show ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </Button>
                </div>
              </div>
              <PasswordRules id="set-pw-rules" password={password} />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="set-pw-confirm">Confirm password</Label>
              <Input
                id="set-pw-confirm"
                type={show ? "text" : "password"}
                autoComplete="new-password"
                value={confirm}
                maxLength={PASSWORD_MAX}
                onChange={(e) => setConfirm(e.target.value)}
                className="font-mono"
              />
              {mismatch ? <p className="text-xs text-destructive">The passwords don't match.</p> : null}
            </div>

            {staff ? (
              <label className="flex items-start gap-2.5 text-sm cursor-pointer">
                <Checkbox checked={forceChange} onCheckedChange={(v) => setForceChange(v === true)} className="mt-0.5" />
                <span>
                  Ask them to change it when they next sign in
                  <span className="block text-xs text-muted-foreground">Recommended, so only they know their password. Until they change it, they can't use the admin panel.</span>
                </span>
              </label>
            ) : null}
          </div>
          <DialogFooter>
            <DialogClose asChild><Button type="button" variant="outline">Cancel</Button></DialogClose>
            <Button type="submit" disabled={!valid || busy}>{busy ? "Saving…" : "Set password"}</Button>
          </DialogFooter>
        </DialogForm>
      </DialogContent>
    </Dialog>
  );
}
