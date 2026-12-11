import { base44 } from "@/api/base44Client";

/**
 * Write an admin action to the activity log.
 * Never throws — auditing must not break the action it records.
 */
export async function logAdminAction(action, { targetType, targetId, details, actor } = {}) {
  try {
    // In /admin the actor is the staff session, never a customer who happens
    // to be signed in on the same browser. The database also stamps the
    // actor from the session (stamp_activity_actor), so this is only a hint.
    let who = actor;
    if (!who) {
      const inAdmin = typeof window !== "undefined" && window.location.pathname.startsWith("/admin");
      try { who = inAdmin ? await base44.adminAuth.me() : await base44.auth.me(); } catch { who = null; }
    }
    await base44.entities.ActivityLog.create({
      action,
      actor_id: who?.id || null,
      actor_name: who?.full_name || who?.email || "admin",
      target_type: targetType || null,
      target_id: targetId ? String(targetId) : null,
      details: typeof details === "string" ? details : details ? JSON.stringify(details) : null,
    });
  } catch {
    /* audit is best-effort */
  }
}
