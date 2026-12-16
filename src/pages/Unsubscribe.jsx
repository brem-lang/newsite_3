import React from "react";
import { getRouteApi, Link } from "@tanstack/react-router";
import { Loader2, MailX } from "lucide-react";
import AuthLayout from "@/components/AuthLayout";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n";
import { useUnsubscribe } from "@/lib/queries/account";

const route = getRouteApi("/unsubscribe");

/**
 * Where the link in an announcement leads. Works signed out. It asks for one
 * click, because mail scanners open every link in an email.
 */
export default function Unsubscribe() {
  const { t } = useI18n();
  const u = t.unsubscribe;
  const { token } = route.useSearch();
  const unsubscribe = useUnsubscribe();
  const invalid = !token || unsubscribe.error?.message === "invalid_link";

  return (
    <AuthLayout
      icon={MailX}
      title={unsubscribe.isSuccess ? u.doneTitle : invalid ? u.invalidTitle : u.title}
      footer={<Link to="/account" className="font-medium text-primary hover:underline">{u.account}</Link>}
    >
      <div className="space-y-4 text-center" role="status">
        <p className="text-sm text-foreground">{unsubscribe.isSuccess ? u.doneBody : invalid ? u.invalidBody : u.body}</p>
        {!unsubscribe.isSuccess && !invalid && (
          <>
            {unsubscribe.error && <p role="alert" className="text-sm text-destructive">{u.failed}</p>}
            <Button type="button" className="gold-button h-12 w-full text-base font-bold" disabled={unsubscribe.isPending} onClick={() => unsubscribe.mutate(token)}>
              {unsubscribe.isPending && <Loader2 className="me-2 h-4 w-4 animate-spin" aria-hidden="true" />} {u.button}
            </Button>
          </>
        )}
      </div>
    </AuthLayout>
  );
}
