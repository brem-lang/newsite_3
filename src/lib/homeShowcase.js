import { effectiveStatus } from "@/lib/auction";

/** How many auctions the home page showcase can hold. */
export const MAX_HOME_SLOTS = 6;

/**
 * Still worth showing to visitors: not ended (or archived, which counts as
 * ended), not cancelled. Every home-page pick goes through this.
 */
export const isRunningAuction = (a) => {
  if (!a) return false;
  const s = effectiveStatus(a);
  return s !== "ended" && a.status !== "voided" && a.status !== "voiding";
};

/**
 * Admin highlight order: starred auctions first, by their position (1, 2, …),
 * ties broken by newest so the result is stable. Unstarred ones compare equal.
 */
export const featuredRank = (a) => (a?.featured ? Number(a.featured_order) || Number.MAX_SAFE_INTEGER - 1 : Number.MAX_SAFE_INTEGER);
export const compareFeatured = (a, b) => featuredRank(a) - featuredRank(b);

/**
 * Auctions shown on the home page, in the order the admin picked.
 * Ended/voided rounds never appear. When nothing is starred we fall back to
 * the newest still-running auctions so the home page is never empty.
 */
export function selectHomeAuctions(auctions, limit = MAX_HOME_SLOTS) {
  const running = (auctions || []).filter(isRunningAuction);
  const featured = running
    .filter((a) => a.featured)
    .sort((a, b) => compareFeatured(a, b) || new Date(b.created_date || 0) - new Date(a.created_date || 0));
  const rest = running
    .filter((a) => !a.featured)
    .sort((a, b) => new Date(b.created_date || 0) - new Date(a.created_date || 0));
  // Starred auctions come first, then the newest running ones fill the free slots.
  return [...featured, ...rest].slice(0, limit);
}
