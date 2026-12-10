import React from "react";
import { CheckCircle2, Mail, MapPin, Clock, Phone, MessageCircle } from "lucide-react";
import { useI18n } from "@/lib/i18n";

export default function AboutBlock() {
  const { t } = useI18n();
  const c = t.site.contact;
  const cards = [
    { icon: Mail, label: c.email, value: c.emailValue, href: `mailto:${c.emailValue}` },
    { icon: Phone, label: c.phone, value: c.phoneValue, href: c.phoneHref },
    { icon: MessageCircle, label: c.whatsapp, value: c.whatsappValue },
    { icon: MapPin, label: c.location, value: c.locationValue },
    { icon: Clock, label: c.hours, value: c.hoursValue, wide: true }
  ];
  return (
    <section id="about" className="max-w-6xl mx-auto px-4 sm:px-6 pb-8 sm:pb-14 scroll-mt-20">
      <div className="grid lg:grid-cols-2 gap-3 sm:gap-4">
        <div className="native-panel rounded-xl p-4 sm:p-7">
          <h2 className="font-display text-base sm:text-xl font-extrabold tracking-tight text-foreground">{t.site.about.title}</h2>
          <p className="text-xs sm:text-sm text-muted-foreground mt-2 leading-relaxed line-clamp-3 sm:line-clamp-none">{t.site.about.text}</p>
          <ul className="mt-3 sm:mt-4 grid grid-cols-2 gap-x-3 gap-y-1.5 sm:gap-2">
            {t.site.about.bullets.map((b, i) => (
              <li key={i} className="flex items-start gap-2 text-xs sm:text-sm text-foreground">
                <CheckCircle2 className="w-4 h-4 text-primary shrink-0 mt-0.5" /><span>{b}</span>
              </li>
            ))}
          </ul>
        </div>
        <div id="contact" className="native-panel rounded-xl p-4 sm:p-7 scroll-mt-20">
          <h2 className="font-display text-base sm:text-xl font-extrabold tracking-tight text-foreground">{t.site.contact.title}</h2>
          <p className="text-xs sm:text-sm text-muted-foreground mt-1 hidden sm:block">{t.site.contact.subtitle}</p>
          <div className="mt-3 sm:mt-4 grid grid-cols-2 gap-2 sm:gap-3">
            {cards.map((card, i) => {
              const Icon = card.icon;
              const body = (
                <>
                  <Icon className="w-4 h-4 text-primary" />
                  <p className="text-[10px] uppercase tracking-wider text-muted-foreground">{card.label}</p>
                  <p className="font-bold text-xs text-foreground break-words">{card.value}</p>
                </>
              );
              const cls = "block rounded-lg border border-border bg-muted/50 p-2.5 sm:p-3.5 space-y-1" + (card.wide ? " col-span-2" : "");
              return card.href ? (
                <a key={i} href={card.href} className={cls + " transition-colors hover:border-primary/40 hover:bg-muted"}>{body}</a>
              ) : (
                <div key={i} className={cls}>{body}</div>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
