import React from "react";
import { Check, Circle, Eye, EyeOff } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import { passwordChecks } from "@/lib/passwordRule";
import { cn } from "@/lib/utils";

/**
 * Live checklist for a new password. Give it the id the password box names in
 * aria-describedby. Pass onToggleShow to add a show/hide button to the row.
 */
export default function PasswordRules({ id, password, show = false, onToggleShow, className }) {
  const { t } = useI18n();
  const r = t.authp.pwRules;
  const checks = passwordChecks(password);
  return (
    <div className={cn("flex items-start justify-between gap-2", className)}>
      <ul id={id} className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] leading-snug">
        {["length", "letter", "number"].map((key) => (
          <li key={key} className={cn("inline-flex items-center gap-1", checks[key] ? "text-success" : "text-muted-foreground")}>
            {checks[key] ? <Check className="w-3 h-3" aria-hidden="true" /> : <Circle className="w-3 h-3" aria-hidden="true" />}
            {r[key]}
            {checks[key] && <span className="sr-only">({r.done})</span>}
          </li>
        ))}
      </ul>
      {onToggleShow && (
        <button
          type="button"
          onClick={onToggleShow}
          aria-pressed={show}
          aria-label={r.showLabel}
          className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-primary hover:underline"
        >
          {show ? <EyeOff className="w-3.5 h-3.5" aria-hidden="true" /> : <Eye className="w-3.5 h-3.5" aria-hidden="true" />}
          {show ? r.hide : r.show}
        </button>
      )}
    </div>
  );
}
