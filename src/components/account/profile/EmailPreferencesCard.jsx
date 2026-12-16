import React, { useId } from "react";
import { Mail } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/lib/i18n";
import { useMe, useSetMarketingEmails } from "@/lib/queries/account";
import { Switch } from "@/components/ui/switch";

/** The member's choice to get announcements by email. Off until they turn it on. */
export default function EmailPreferencesCard() {
  // The account page and its edit dialog can both show this card.
  const id = useId();
  const { t } = useI18n();
  const p = t.account.profile;
  const { data: me } = useMe();
  const save = useSetMarketingEmails();
  const on = save.isPending ? save.variables : !!me?.marketing_emails;

  const change = async (next) => {
    try {
      await save.mutateAsync(next);
      toast.success(next ? p.offersOn : p.offersOff);
    } catch {
      toast.error(p.offersFailed);
    }
  };

  return (
    <div className="flex items-center gap-3 rounded-2xl border border-border bg-card p-4">
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
        <Mail className="h-4 w-4" aria-hidden="true" />
      </span>
      <label htmlFor={id} className="min-w-0 flex-1 cursor-pointer">
        <span className="block font-heading text-sm font-semibold">{p.offers}</span>
        <span className="block text-xs text-muted-foreground">{me && !me.is_verified ? p.offersUnverified : p.offersHint}</span>
      </label>
      <Switch id={id} checked={on} disabled={!me || save.isPending} onCheckedChange={change} />
    </div>
  );
}
