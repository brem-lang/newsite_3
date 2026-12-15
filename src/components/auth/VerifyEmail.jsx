import { useEffect, useState } from "react";
import { Loader2, Mail } from "lucide-react";
import { base44 } from "@/api/base44Client";
import AuthLayout from "@/components/AuthLayout";
import { Button } from "@/components/ui/button";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";
import { toast } from "@/components/ui/use-toast";
import { postLoginDest } from "@/lib/authReturnTo";
import { useI18n } from "@/lib/i18n";
import { trackRegistrationOnNextPage } from "@/lib/metaPixel";

// Supabase refuses a new email within 60s of the last one, so "Resend" waits
// the same amount.
export const RESEND_COOLDOWN = 60;

/** Seconds left when Supabase answers "you can only request this after N seconds", else 0. */
export const resendWait = (err) => Number(/after (\d+) seconds?/i.exec(err?.message || "")?.[1]) || 0;

/**
 * Six-digit email code step. Shown after sign-up, and at login for an account
 * whose email was never confirmed. The caller has already requested a code.
 */
export default function VerifyEmail({ email, initialWait = RESEND_COOLDOWN, initialError = "" }) {
  const { t } = useI18n();
  const [otpCode, setOtpCode] = useState("");
  const [error, setError] = useState(initialError);
  const [loading, setLoading] = useState(false);
  const [resendIn, setResendIn] = useState(initialWait);
  const [resending, setResending] = useState(false);

  useEffect(() => {
    if (resendIn <= 0) return;
    const id = setTimeout(() => setResendIn((s) => s - 1), 1000);
    return () => clearTimeout(id);
  }, [resendIn]);

  const handleVerify = async () => {
    setError("");
    setLoading(true);
    try {
      const result = await base44.auth.verifyOtp({ email, otpCode });
      if (result?.access_token) {
        base44.auth.setToken(result.access_token);
      }
      trackRegistrationOnNextPage();
      window.location.href = postLoginDest();
    } catch (err) {
      setError(err.message || t.authp.invalidCode);
    } finally {
      setLoading(false);
    }
  };

  const handleResend = async () => {
    if (resendIn > 0 || resending) return;
    setError("");
    setResending(true);
    try {
      await base44.auth.resendOtp(email);
      setResendIn(RESEND_COOLDOWN);
      toast({
        title: t.authp.codeSent,
        description: t.authp.codeSentDesc,
      });
    } catch (err) {
      const wait = resendWait(err);
      if (wait > 0) setResendIn(wait);
      else setError(err.message || t.authp.resendFailed);
    } finally {
      setResending(false);
    }
  };

  return (
    <AuthLayout
      icon={Mail}
      title={t.authp.verifyTitle}
      subtitle={t.authp.verifySubtitle.replace("{email}", email)}
    >
      {error && (
        <div className="mb-4 p-3 rounded-lg bg-destructive/10 text-destructive text-sm">
          {error}
        </div>
      )}
      <div className="flex justify-center mb-6">
        <InputOTP
          maxLength={6}
          value={otpCode}
          onChange={setOtpCode}
          autoFocus
          autoComplete="one-time-code"
        >
          <InputOTPGroup>
            <InputOTPSlot index={0} />
            <InputOTPSlot index={1} />
            <InputOTPSlot index={2} />
            <InputOTPSlot index={3} />
            <InputOTPSlot index={4} />
            <InputOTPSlot index={5} />
          </InputOTPGroup>
        </InputOTP>
      </div>
      <p className="mb-6 rounded-lg border border-border bg-muted/40 p-3 text-center text-xs text-muted-foreground">
        {t.authp.checkSpam}
      </p>
      <Button
        className="w-full h-12 gold-button text-base font-bold"
        onClick={handleVerify}
        disabled={loading || otpCode.length < 6}
      >
        {loading ? (
          <>
            <Loader2 className="w-4 h-4 mr-2 animate-spin" />
            {t.authp.verifying}
          </>
        ) : (
          t.authp.verifyBtn
        )}
      </Button>
      <p className="text-center text-sm text-muted-foreground mt-4">
        {t.authp.noCode}{" "}
        <Button
          variant="link"
          size="sm"
          onClick={handleResend}
          disabled={resendIn > 0 || resending}
          className="h-auto p-0 align-baseline tabular-nums"
        >
          {resendIn > 0 ? t.authp.resendIn.replace("{s}", resendIn) : t.authp.resend}
        </Button>
      </p>
    </AuthLayout>
  );
}
