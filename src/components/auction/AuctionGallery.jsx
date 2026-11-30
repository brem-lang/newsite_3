import React from "react";
import { Image } from "@/components/ui/image";
import { useI18n } from "@/lib/i18n";

/**
 * The product photo, filling the auction card's shape (415:285) edge to edge
 * like the cards do, with no blurred side bands. Images saved by the admin
 * resize editor are exactly this shape, so nothing is cut off for them.
 */
export function AuctionPhoto({ auction, className }) {
  return (
    <div className={className ?? "relative aspect-[415/285] overflow-hidden bg-muted"}>
      <Image
        src={auction.image_url}
        alt={auction.title}
        fittingType="fill"
        className="absolute inset-0 h-full w-full"
      />
    </div>
  );
}

export default function AuctionGallery({ auction }) {
  const { t } = useI18n();
  return (
    <div className="native-panel rounded-xl overflow-hidden">
      <div className="relative aspect-square bg-muted group">
        <Image src={auction.image_url} alt={auction.title} className="w-full h-full transition-transform duration-500 group-hover:scale-105" fittingType="fill" />
      </div>
      <div className="px-4 py-3 border-t border-border text-xs text-muted-foreground">{t.auction.gallery}: <span className="text-foreground font-bold">{auction.title}</span></div>
    </div>
  );
}
