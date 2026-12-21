import React, { useState } from "react";
import { Link } from "@tanstack/react-router";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Mail, ArrowLeft, Loader2 } from "lucide-react";
import AuthLayout from "@/components/AuthLayout";
import { useI18n } from "@/lib/i18n";
import { cleanEmail } from "@/lib/cleanEmail";

export default function ForgotPassword() {
  const { t } = useI18n();
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      await base44.auth.resetPasswordRequest(email);
      setSent(true);
    } catch (err) {
      // Anything else looks like success, so nobody can probe which emails
      // exist. The bot check says nothing about the email, and no email is
      // sent when it fails, so that one is shown.
      if (err?.code === "captcha_failed") setError(err.message);
      else setSent(true);
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout
      icon={Mail}
      title={t.authp.forgotTitle}
      subtitle={t.authp.forgotSubtitle}
      footer={
        <Link to="/login" className="text-primary font-medium hover:underline">
          <ArrowLeft className="w-3 h-3 inline mr-1" />{t.authp.backToLogin}
        </Link>
      }
    >
      {sent ? (
        <div className="space-y-3 text-center">
          <p className="text-sm text-foreground">{t.authp.forgotSent}</p>
          <p className="rounded-lg border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
            {t.authp.checkSpam}
          </p>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          {error && (
            <div role="alert" className="p-3 rounded-lg bg-destructive/10 text-destructive text-sm">
              {error}
            </div>
          )}
          <div className="space-y-2">
            <Label htmlFor="email">{t.authp.email}</Label>
            <div className="relative">
              <Mail className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" aria-hidden="true" />
              <Input
                id="email"
                type="email"
                autoComplete="email"
                autoFocus
                placeholder={t.authp.emailPlaceholder}
                value={email}
                onChange={(e) => setEmail(cleanEmail(e.target.value))}
                className="pl-10 h-12"
                required
              />
            </div>
          </div>
          <Button type="submit" className="w-full h-12 gold-button text-base font-bold" disabled={loading}>
            {loading ? (
              <>
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                {t.authp.sending}
              </>
            ) : (
              t.authp.sendLink
            )}
          </Button>
        </form>
      )}
    </AuthLayout>
  );
}
