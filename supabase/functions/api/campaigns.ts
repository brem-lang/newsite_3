/**
 * Announcement campaigns: sending a saved email design to the members who
 * turned on offers and news. The queue and the rules about who gets it live in
 * the database (migrations/20261223000000_email_campaigns.sql); this file
 * checks the request, renders each email and sends it.
 */
import { supabaseAdmin } from "./client.ts";
import { mailerConfigured, mailerProblem, sendMail, SITE_URL } from "./mailer.ts";
import { allBlocks, designProblems, MAX_BLOCKS, renderEmail, type EmailDesign } from "./emailRender.ts";

// deno-lint-ignore no-explicit-any
type Row = any;
type Payload = Record<string, any>;
type Result = { data: Record<string, any>; status: number };

const admin: any = supabaseAdmin;
const ok = (data: Row = { ok: true }): Result => ({ data, status: 200 });
const fail = (error: string, status = 400): Result => ({ data: { error }, status });

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Emails per minute, over all campaigns. Sign-up codes share the domain's
 * hourly limit (500 suggested in supabase/README.md), so this leaves room.
 */
const PER_MINUTE = Math.min(60, Math.max(1, Math.round(Number(Deno.env.get("EMAIL_CAMPAIGN_PER_MINUTE")) || 5)));

async function rpc(name: string, args: Row = {}) {
  const { data, error } = await admin.rpc(name, args);
  if (error) throw new Error(error.message || `${name} failed`);
  return data;
}

async function must<T extends { error: unknown }>(query: PromiseLike<T>): Promise<T> {
  const res = await query;
  const error = res.error as { message?: string } | null;
  if (error) throw new Error(error.message || "write_failed");
  return res;
}

/** Auctions used by a design's auction cards, by id. */
export async function designAuctions(design: EmailDesign): Promise<Record<string, Row>> {
  const ids = [...new Set(allBlocks(design.blocks).filter((b) => b.type === "auction").map((b) => String(b["auction_id"] || "")))]
    .filter((id) => UUID.test(id));
  if (!ids.length) return {};
  const { data } = await admin.from("auctions")
    .select("id, title, image_url, market_price, entry_fee, status, scheduled_start_time, end_time").in("id", ids);
  return Object.fromEntries((data || []).map((a: Row) => [a["id"], a]));
}

/** Who a campaign goes to, or a message saying what is missing. */
async function readAudience(body: Payload): Promise<{ audience: string; auction: Row | null } | string> {
  const audience = String(body["audience"] || "");
  if (!["all", "winners", "auction"].includes(audience)) return "Choose who to send to";
  if (audience !== "auction") return { audience, auction: null };
  const id = String(body["auction_id"] || "");
  if (!UUID.test(id)) return "Choose an auction";
  const { data } = await admin.from("auctions").select("id, title").eq("id", id).maybeSingle();
  return data ? { audience, auction: data } : "This auction no longer exists";
}

const audienceCount = async (target: { audience: string; auction: Row | null }) =>
  Number((await rpc("email_audience_count", { _audience: target.audience, _auction_id: target.auction?.["id"] ?? null })) || 0);

/** How many members would get it, and how fast. */
export async function emailAudience(_actor: Row, body: Payload) {
  const target = await readAudience(body);
  if (typeof target === "string") return fail(target);
  return ok({ count: await audienceCount(target), per_minute: PER_MINUTE });
}

/**
 * Sends a saved announcement now, or at `scheduled_at`. `id` comes from the
 * browser and names this send, so a repeated request never sends it twice.
 */
export async function sendCampaign(actor: Row, body: Payload) {
  const id = String(body["id"] || "");
  if (!UUID.test(id) || !UUID.test(String(body["template_id"] || ""))) return fail("Missing email");
  if (!SITE_URL || !mailerConfigured()) return fail("Email sending isn't set up yet", 502);

  const { data: template } = await admin.from("email_templates").select("*").eq("id", body["template_id"]).maybeSingle();
  if (!template || template["kind"] !== "announcement") return fail("This email no longer exists", 404);
  const design: EmailDesign = {
    kind: "announcement",
    key: null,
    subject: template["subject"],
    preview_text: template["preview_text"],
    blocks: template["blocks"],
    settings: template["settings"],
  };
  if (allBlocks(design.blocks).length > MAX_BLOCKS) return fail("This email is too large to send");
  const problems = designProblems(design, { siteUrl: SITE_URL, auctions: await designAuctions(design) });
  if (problems.length) return fail(problems[0]!);

  const target = await readAudience(body);
  if (typeof target === "string") return fail(target);

  let at: Date | null = null;
  if (body["scheduled_at"]) {
    at = new Date(body["scheduled_at"]);
    if (Number.isNaN(at.getTime())) return fail("Pick a valid date and time");
    if (at.getTime() <= Date.now()) return fail("Pick a time in the future");
  } else if (!(await audienceCount(target))) {
    return fail("Nobody in this group gets announcements yet");
  }

  const { error } = await admin.from("email_campaigns").insert({
    id,
    template_id: template["id"],
    name: template["name"],
    subject: template["subject"],
    design,
    audience: target.audience,
    auction_id: target.auction?.["id"] ?? null,
    auction_title: target.auction?.["title"] ?? null,
    created_by: actor["id"],
    ...(at ? { scheduled_at: at.toISOString() } : {}),
  });
  // 23505: an earlier, repeated request already created this send.
  if (error && error.code !== "23505") throw new Error(error.message);
  // Lists the recipients now. The emails themselves go out with the next tick.
  if (!at) await rpc("start_due_email_campaigns");
  return ok({ ok: true, id });
}

export async function cancelCampaign(_actor: Row, body: Payload) {
  const id = String(body["id"] || "");
  if (!UUID.test(id)) return fail("Missing campaign");
  if (!(await rpc("cancel_email_campaign", { _id: id }))) return fail("This send has already finished");
  await rpc("sync_email_campaigns");
  return ok();
}

/** The unsubscribe link in an announcement. No sign-in: the token is the proof. */
export async function unsubscribe(token: unknown): Promise<Result> {
  const value = String(token || "");
  if (!/^[0-9a-f]{48}$/.test(value)) return fail("invalid_link", 404);
  return (await rpc("unsubscribe_marketing", { _token: value })) ? ok() : fail("invalid_link", 404);
}

/** The scheduled job (once a minute): starts due campaigns and sends the next few emails. */
export async function emailTick() {
  await rpc("start_due_email_campaigns");

  // Check the mail server before taking emails from the queue, so an outage
  // pauses a campaign instead of marking its emails as failed.
  const problem = SITE_URL ? await mailerProblem() : "SITE_URL not configured";
  if (problem) {
    console.error(`announcements on hold: ${problem}`);
    await must(admin.from("email_campaigns")
      .update({ last_error: "On hold: the mail server can't be reached. Sending continues when it's back." })
      .eq("status", "sending").is("last_error", null));
    await rpc("sync_email_campaigns");
    return { sent: 0, on_hold: true };
  }
  await must(admin.from("email_campaigns").update({ last_error: null }).not("last_error", "is", null));

  const rows: Row[] = (await rpc("claim_campaign_emails", { _limit: PER_MINUTE })) || [];
  let sent = 0;
  if (rows.length) {
    const { data } = await must<Row>(admin.from("email_campaigns").select("id, design")
      .in("id", [...new Set(rows.map((r) => r["campaign_id"]))]));
    const campaigns = new Map<string, { design: EmailDesign; auctions: Record<string, Row> }>();
    for (const c of (data || []) as Row[]) campaigns.set(c["id"], { design: c["design"], auctions: await designAuctions(c["design"]) });

    for (const row of rows) {
      let error = "";
      try {
        const { design, auctions } = campaigns.get(row["campaign_id"])!;
        const fullName = String(row["full_name"] || "").trim();
        const email = renderEmail(design, {
          siteUrl: SITE_URL,
          vars: {
            first_name: String(row["first_name"] || "").trim() || fullName.split(/\s+/)[0] || "",
            full_name: fullName,
            email: row["email"],
          },
          auctions,
          unsubscribeUrl: `${SITE_URL}/unsubscribe?token=${row["token"]}`,
        });
        const res = await sendMail(row["email"], email.subject, email.text, email.html, {
          // The "Unsubscribe" button Gmail and Yahoo show next to the sender.
          "List-Unsubscribe": `<${SITE_URL}/functions/v1/api?unsubscribe=${row["token"]}>`,
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        });
        if (!res.ok) error = res.error;
      } catch (e) {
        error = String((e as Error)?.message || e).slice(0, 500);
      }
      if (!error) sent++;
      // If this write fails, the row stays "sending" and is later closed as
      // failed. It is never sent again.
      const { error: writeError } = await admin.from("email_campaign_recipients")
        .update({ status: error ? "failed" : "sent", error: error || null, finished_at: new Date().toISOString() })
        .eq("id", row["id"]);
      if (writeError) console.error(`announcement ${row["id"]}: result not saved: ${writeError.message}`);
    }
  }
  await rpc("sync_email_campaigns");
  return { sent, failed: rows.length - sent };
}
