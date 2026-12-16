/**
 * Who still has to be verified before joining or bidding. Confirming the email
 * address verifies a member (verify_on_email_confirm in the database); staff
 * can also verify or reject them in Admin → Verification.
 * Mirrors the server check in joinAuction / placeBid
 * (supabase/functions/api/handlers.ts): staff can't play at all, so they have
 * nothing to wait for, and a per-user
 * "allow" override for the action skips it too.
 */
export const isStaffUser = (user) => user?.account_type === "staff" || user?.role === "admin";

export function needsVerification(user, cap = "join_auctions") {
  if (!user || isStaffUser(user)) return false;
  if (user.is_verified || user.verification_status === "verified") return false;
  return user.permissions?.[cap] !== "allow";
}

/**
 * The status to show for a member (admin lists and the member's own account
 * page): staff are shown as "staff" (no verification needed) instead of
 * their stored "pending".
 */
export const displayVerification = (user, fallback = "pending") =>
  isStaffUser(user) ? "staff" : user?.verification_status || fallback;
