/**
 * Single entry point for the app's server actions:
 *   POST /functions/v1/api  { name, payload }  ->  { data, status }
 *
 * The caller is identified from their Supabase session token; each handler
 * then checks what that user may do (member vs staff capabilities).
 * "auctionTick" and "emailTick" are scheduled jobs, authorised with private
 * tokens stored in public.cron_tokens instead of a user session. Unsubscribing
 * from announcements needs no session either: the link's token is the proof.
 */
import { supabaseAdmin } from "./client.ts";
import { emailTick, unsubscribe } from "./campaigns.ts";
import { finalizeAuctions, runBackendFunction } from "./handlers.ts";
import { tgRetryOutbox } from "./telegram.ts";

/** Every minute: auctions first, then any Telegram alerts still waiting to be sent. */
async function auctionTick() {
  const result = await finalizeAuctions();
  await tgRetryOutbox();
  return result;
}

/** Scheduled jobs: the token's name in cron_tokens, and what to run. */
const JOBS = new Map<string, { token: string; run: () => Promise<unknown> }>([
  ["auctionTick", { token: "auction_tick", run: auctionTick }],
  ["emailTick", { token: "email_tick", run: emailTick }],
]);

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-tick-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

// Always HTTP 200 with the real status inside, matching what the app expects.
const reply = (data: unknown, status = 200) =>
  new Response(JSON.stringify({ data, status }), { status: 200, headers: { ...CORS, "Content-Type": "application/json" } });

async function sha256(value: string) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}
async function sameSecret(a: string, b: string) {
  const [x, y] = await Promise.all([sha256(a), sha256(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return reply({ error: "Method not allowed" }, 405);

  // One-click unsubscribe: Gmail and Yahoo post a form to the address in the
  // List-Unsubscribe header (campaigns.ts).
  const unsubscribeToken = new URL(req.url).searchParams.get("unsubscribe");
  if (unsubscribeToken !== null) {
    try {
      const result = await unsubscribe(unsubscribeToken);
      return new Response(result.status === 200 ? "Unsubscribed" : "Unknown link", { status: result.status, headers: CORS });
    } catch (e) {
      console.error("api", "unsubscribe", e);
      return new Response("Try again later", { status: 500, headers: CORS });
    }
  }

  let body: { name?: unknown; payload?: Record<string, unknown> };
  try {
    body = await req.json();
  } catch {
    return reply({ error: "Invalid JSON" }, 400);
  }
  const name = typeof body?.name === "string" ? body.name : "";
  if (!name) return reply({ error: "Missing function name" }, 400);

  const job = JOBS.get(name);
  if (job) {
    const provided = req.headers.get("x-tick-token") || "";
    const { data } = await supabaseAdmin.from("cron_tokens").select("token").eq("name", job.token).maybeSingle();
    const expected = (data as { token?: string } | null)?.token || "";
    if (!provided || !expected || !(await sameSecret(provided, expected))) return reply({ error: "Unauthorized" }, 401);
    return reply(await job.run());
  }

  if (name === "unsubscribe") {
    try {
      const result = await unsubscribe(body.payload?.["token"]);
      return reply(result.data, result.status);
    } catch (e) {
      console.error("api", name, e);
      return reply({ error: "server_error" }, 500);
    }
  }

  const jwt = /^Bearer (.+)$/.exec(req.headers.get("authorization") || "")?.[1] || "";
  const { data: auth } = jwt ? await supabaseAdmin.auth.getUser(jwt) : { data: { user: null } };
  if (!auth?.user) return reply({ error: "Unauthorized" }, 401);

  try {
    // Request context for anti-collusion checks: the caller's IP (first hop of
    // the proxy chain) and whether their email address is confirmed.
    const fwd = req.headers.get("x-forwarded-for") || "";
    const ip =
      req.headers.get("cf-connecting-ip") ||
      fwd.split(",")[0].trim() ||
      req.headers.get("x-real-ip") ||
      "";
    const result = await runBackendFunction(name, body.payload || {}, auth.user.id, {
      ip: ip.slice(0, 64),
      userAgent: (req.headers.get("user-agent") || "").slice(0, 300),
      emailConfirmed: !!auth.user.email_confirmed_at,
    });
    return reply(result.data, result.status);
  } catch (e) {
    console.error("api", name, e);
    return reply({ error: e instanceof Error ? e.message : "server_error" }, 500);
  }
});
