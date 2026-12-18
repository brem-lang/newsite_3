/**
 * Telegram alerts for top-ups (TELEGRAM-TOPUP-ALERTS-PLAN.md): one-way posts to the
 * payments team's private channel. Nothing here may slow down or break a top-up:
 * sends run in the background, never throw, and failures go to telegram_outbox,
 * which the auction tick retries for up to 24 hours.
 *
 * Env (functions service): TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID. Without them alerts
 * are skipped. The request URL contains the token, so it must never be logged.
 */
import { supabaseAdmin } from "./client.ts";
import { SITE_URL } from "./mailer.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = any;
const admin: Row = supabaseAdmin;

const token = () => (Deno.env.get("TELEGRAM_BOT_TOKEN") || "").trim();
const chatId = () => (Deno.env.get("TELEGRAM_CHAT_ID") || "").trim();
export const tgConfigured = () => !!token() && !!chatId();

const TIMEOUT_MS = 4000;
const BATCH = 15; // Telegram allows about 20 posts a minute in a channel
const MAX_AGE_MS = 24 * 3600_000;

type Sent = { ok: boolean; result?: Row; retryAfter?: number; error?: string };

/** One Bot API call. Never throws, never exposes the URL. */
async function call(method: string, body: Row): Promise<Sent> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`https://api.telegram.org/bot${token()}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: abort.signal,
    });
    const data: Row = await res.json().catch(() => null);
    if (res.ok && data?.ok) return { ok: true, result: data.result };
    return {
      ok: false,
      retryAfter: Number(data?.parameters?.retry_after) || undefined,
      error: String(data?.description || `HTTP ${res.status}`).slice(0, 200),
    };
  } catch {
    return { ok: false, error: abort.signal.aborted ? "Telegram didn't answer in time" : "Couldn't reach Telegram" };
  } finally {
    clearTimeout(timer);
  }
}

async function tgSend(text: string): Promise<Sent> {
  const sent = await call("sendMessage", {
    chat_id: chatId(),
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true,
  });
  if (sent.ok) await admin.from("telegram_state").update({ last_sent_at: new Date().toISOString() }).eq("id", 1);
  else console.error("telegram", sent.error);
  return sent;
}

/** Run after the response when the runtime allows it; otherwise wait (sends are capped at 4 s). */
async function background(work: () => Promise<void>) {
  const job = work().catch((e) => console.error("telegram", (e as Error)?.name || "error"));
  const runtime = (globalThis as Row).EdgeRuntime;
  if (typeof runtime?.waitUntil === "function") runtime.waitUntil(job);
  else await job;
}

/* ------------------------------- messages ------------------------------- */

/**
 * Text typed by a person: one line, at most 100 characters, HTML-escaped. The word
 * joiner after . @ / : # keeps Telegram from turning it into a link or a mention.
 */
export function tgEscape(value: unknown) {
  const line = String(value ?? "").replace(/\s+/g, " ").trim();
  const chars = Array.from(line);
  const cut = chars.length > 100 ? `${chars.slice(0, 99).join("")}…` : line;
  return cut
    .replace(/([.@/:#])(?=\S)/g, "$1\u2060")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

const personName = (p: Row) => String(p?.["full_name"] || "").trim() || p?.["email"] || "Unknown member";
const digits = (n: unknown) =>
  Math.abs(Number(n || 0)).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** "₱5,000.00", "AED 100.00": same rule as formatIn() in src/lib/topup.js. */
function paidText(txn: Row, symbol?: string | null) {
  const currency = String(txn["paid_currency"] || "USD");
  let sign = currency === "USD" ? "$" : symbol;
  if (!sign) {
    try {
      sign = new Intl.NumberFormat("en-US", { style: "currency", currency, currencyDisplay: "narrowSymbol" })
        .formatToParts(0).find((p) => p.type === "currency")?.value;
    } catch { /* unknown code: shown as is */ }
  }
  sign = sign || currency;
  return tgPlain(`${sign}${/^[A-Za-z]+$/.test(sign) ? " " : ""}${digits(txn["paid_amount"] ?? txn["amount"])}`);
}
const tgPlain = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const creditText = (txn: Row) =>
  txn["paid_currency"] && txn["paid_currency"] !== "USD" ? ` → $${digits(txn["amount"])}` : "";
const openLine = (txn: Row) => (SITE_URL ? [`Open: ${SITE_URL}/admin/payments?txn=${txn["id"]}`] : []);

export function msgNewTopup(txn: Row, member: Row, dups: Row[], symbol?: string | null) {
  const warn = (kind: string, what: string) =>
    dups.filter((d) => d["kind"] === kind).slice(0, 3).map((d) =>
      `⚠️ Same ${what} used on top-up ${tgEscape(d["reference_code"] || String(d["id"]).slice(0, 8))} (${tgEscape(d["member_name"] || "Unknown member")})`);
  return [
    "🟡 <b>New top-up to approve</b>",
    `Member: ${tgEscape(personName(member))}`,
    `Amount: ${paidText(txn, symbol)}${creditText(txn)}`,
    `Method: ${tgEscape(txn["description"] || txn["provider"] || "-")}`,
    `Reference: ${tgEscape(txn["reference"] || "-")}`,
    ...warn("reference", "reference"),
    ...warn("image", "screenshot"),
    ...openLine(txn),
  ].join("\n");
}

export function msgDecision(txn: Row, member: Row, actor: Row, approved: boolean, reason: string, symbol?: string | null) {
  const role = actor?.["staff_role"] ? ` (${tgEscape(actor["staff_role"])})` : "";
  return [
    `${approved ? "✅ <b>Top-up approved</b>" : "❌ <b>Top-up rejected</b>"} — ${tgEscape(personName(member))}, ` +
      `${paidText(txn, symbol)}${approved ? creditText(txn) : ""}`,
    `By: ${tgEscape(personName(actor))}${role}`,
    ...(reason ? [`Reason: ${tgEscape(reason)}`] : []),
    ...openLine(txn),
  ].join("\n");
}

/* -------------------------------- alerts -------------------------------- */

/** Everything an alert needs, or null when it must not be sent. */
async function context(txnId: string, flag: string) {
  const [{ data: txn }, { data: settings }] = await Promise.all([
    admin.from("wallet_transactions").select("*").eq("id", txnId).maybeSingle(),
    admin.from("site_settings").select("*").eq("key", "global").maybeSingle(),
  ]);
  if (!txn || txn["is_test"] || settings?.[flag] === false) return null;
  const [{ data: member }, { data: rate }] = await Promise.all([
    admin.from("profiles").select("id, full_name, email, is_test").eq("id", txn["user_id"]).maybeSingle(),
    admin.from("topup_rates").select("symbol").eq("currency", txn["paid_currency"] || "USD").maybeSingle(),
  ]);
  if (member?.["is_test"]) return null;
  return { txn, member, settings, symbol: rate?.["symbol"] as string | null | undefined };
}

async function deliver(txnId: string, text: string) {
  const sent = await tgSend(text);
  if (sent.ok) return;
  const { error } = await admin.from("telegram_outbox").insert({
    transaction_id: txnId,
    text,
    next_try_at: new Date(Date.now() + (sent.retryAfter || 60) * 1000).toISOString(),
  });
  if (error) console.error("telegram outbox", error.message);
}

/** A manual top-up was submitted. */
export async function alertNewTopup(txnId: string) {
  if (!tgConfigured() || !txnId) return;
  await background(async () => {
    const c = await context(txnId, "tg_alert_new_topup");
    if (!c) return;
    let dups: Row[] = [];
    if (c.settings?.["tg_alert_duplicates"] !== false) {
      const { data } = await admin.rpc("topup_duplicates", { _txn_id: txnId });
      dups = data || [];
    }
    await deliver(txnId, msgNewTopup(c.txn, c.member, dups, c.symbol));
  });
}

/** Staff approved or rejected a top-up. */
export async function alertDecision(txnId: string, actor: Row, approved: boolean, reason: string) {
  if (!tgConfigured() || !txnId) return;
  await background(async () => {
    const c = await context(txnId, "tg_alert_decision");
    if (c) await deliver(txnId, msgDecision(c.txn, c.member, actor, approved, reason, c.symbol));
  });
}

/* --------------------------------- retry --------------------------------- */

const inMinutes = (m: number) => new Date(Date.now() + m * 60_000).toISOString();

async function retryOutbox() {
  await admin.from("telegram_outbox").delete().lt("created_at", new Date(Date.now() - MAX_AGE_MS).toISOString());

  const now = new Date().toISOString();
  const { data: due, count } = await admin.from("telegram_outbox").select("id", { count: "exact" })
    .lte("next_try_at", now).order("created_at").limit(BATCH);
  if (!due?.length) return;

  // Too many for one minute: a single summary instead of a flood.
  if ((count || 0) > BATCH) {
    const { data: claimed } = await admin.from("telegram_outbox").update({ next_try_at: inMinutes(5) })
      .lte("next_try_at", now).select("id");
    if (!claimed?.length) return;
    const link = SITE_URL ? `\nOpen: ${SITE_URL}/admin/payments` : "";
    const sent = await tgSend(`⚠️ ${claimed.length} top-up alerts were delayed. Check Admin → Payments.${link}`);
    // In groups of 100: the ids travel in the request address.
    if (sent.ok) for (let i = 0; i < claimed.length; i += 100) {
      await admin.from("telegram_outbox").delete().in("id", claimed.slice(i, i + 100).map((r: Row) => r.id));
    }
    return;
  }

  // Claim first, so an overlapping tick can't post the same alert twice.
  const { data: rows } = await admin.from("telegram_outbox").update({ next_try_at: inMinutes(5) })
    .in("id", due.map((r: Row) => r.id)).lte("next_try_at", now).select("*");
  if (!rows?.length) return;
  rows.sort((a: Row, b: Row) => String(a.created_at).localeCompare(String(b.created_at)));

  const { data: txns, error } = await admin.from("wallet_transactions").select("id, user_id, is_test")
    .in("id", rows.map((r: Row) => r.transaction_id));
  if (error) return;
  const { data: members, error: memberError } = await admin.from("profiles").select("id, is_test")
    .in("id", (txns || []).map((t: Row) => t.user_id));
  if (memberError) return;
  const testers = new Set((members || []).filter((m: Row) => m.is_test).map((m: Row) => m.id));
  const real = new Set((txns || []).filter((t: Row) => !t.is_test && !testers.has(t.user_id)).map((t: Row) => t.id));

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const sent = real.has(row.transaction_id) ? await tgSend(row.text) : { ok: true } as Sent;
    if (sent.ok) {
      await admin.from("telegram_outbox").delete().eq("id", row.id);
      continue;
    }
    // Wait 2, 4, 8… minutes, at most an hour, until the 24-hour limit above.
    const attempts = Number(row.attempts) + 1;
    const wait = Math.max(Math.min(2 ** attempts, 60), (sent.retryAfter || 0) / 60);
    await admin.from("telegram_outbox").update({ attempts, next_try_at: inMinutes(wait) }).eq("id", row.id);
    // Telegram is down or limiting us: the others stay claimed and go out in 5 minutes.
    return;
  }
}

/** From the auction tick, every minute. */
export async function tgRetryOutbox() {
  if (tgConfigured()) await background(retryOutbox);
}

/* ------------------------------ admin card ------------------------------ */

export async function tgStatus() {
  const configured = tgConfigured();
  const [{ data: state }, { count }, chat] = await Promise.all([
    admin.from("telegram_state").select("last_sent_at").eq("id", 1).maybeSingle(),
    admin.from("telegram_outbox").select("id", { count: "exact", head: true }),
    configured ? call("getChat", { chat_id: chatId() }) : Promise.resolve({ ok: false } as Sent),
  ]);
  return {
    configured,
    channel: chat.ok ? chat.result?.title || null : null,
    problem: configured && !chat.ok ? chat.error || "Couldn't reach Telegram" : null,
    last_sent_at: state?.["last_sent_at"] || null,
    waiting: count || 0,
  };
}

export const tgTest = () => tgSend("✅ BidKita test alert");
