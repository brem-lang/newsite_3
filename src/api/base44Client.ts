import { captchaError, captchaOption } from "@/lib/captcha";
import { supabase, supabaseAdmin } from "@/lib/supabase";

/**
 * Design build with real authentication.
 *
 * Keeps the app's `base44.*` call surface. Sign-in is real (self-hosted
 * Supabase):
 *   - auth: customer accounts (Supabase Auth + public.profiles)
 *   - adminAuth: separate staff session for /admin; requires a row in
 *     public.user_roles (admin / super_admin)
 *   - entities: read/write the Supabase tables (row-level security decides
 *     who may write; /admin pages use the staff session)
 *   - functions.invoke: server actions in the "api" Edge Function
 *   - subscribe: live row changes over Supabase Realtime
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = any;

/* ------------------------------- entities ------------------------------- */

const TABLES: Record<string, string> = {
  ActivityLog: "activity_logs",
  Auction: "auctions",
  AuctionCostItem: "auction_cost_items",
  AuctionFinanceOverride: "auction_finance_overrides",
  AuctionFinanceChange: "auction_finance_changes",
  AuctionMessage: "auction_messages",
  AuctionRound: "auction_rounds",
  Bid: "bids",
  BidCredit: "bid_credits",
  BidEvent: "bid_events",
  Brand: "brands",
  Category: "categories",
  Content: "contents",
  Coupon: "coupons",
  EmailCampaign: "email_campaigns",
  EmailTemplate: "email_templates",
  Fulfilment: "fulfilments",
  Notification: "notifications",
  Page: "pages",
  ParticipantNote: "participant_notes",
  PaymentMethod: "payment_methods",
  RefundRequest: "refund_requests",
  Report: "reports",
  Role: "roles",
  ShippingMethod: "shipping_methods",
  SiteSettings: "site_settings",
  SupportTicket: "support_tickets",
  Template: "templates",
  Theme: "themes",
  TopupRate: "topup_rates",
  TopupRateHistory: "topup_rate_history",
  User: "profiles",
  WalletTransaction: "wallet_transactions",
  WinnerPayment: "winner_payments",
};

/**
 * Data calls use the session of the area the visitor is in: the staff session
 * on /admin, the customer session everywhere else.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = (): any =>
  typeof window !== "undefined" && window.location.pathname.startsWith("/admin") ? supabaseAdmin : supabase;

/**
 * Whether `client` has a session. Kept in memory from auth events so data reads
 * don't each pay a getSession() call; falls back to asking until the first
 * event has arrived.
 */
const sessionState = new Map<unknown, { known: boolean; signedIn: boolean }>();

async function hasSession(client: Row): Promise<boolean> {
  let state = sessionState.get(client);
  if (!state) {
    const created = { known: false, signedIn: false };
    sessionState.set(client, created);
    client.auth.onAuthStateChange((_event: string, session: Row) => {
      created.known = true;
      created.signedIn = !!session;
    });
    state = created;
  }
  if (state.known) return state.signedIn;
  const { data } = await client.auth.getSession();
  return !!data?.session;
}

/** "-created_date" -> desc, "display_order" -> asc, "" -> no ordering */
function applySort(query: any, sort?: string | number, limit?: number) {
  // list(sort, limit) but some call sites do list(limit)
  if (typeof sort === "number") {
    limit = sort;
    sort = undefined;
  }
  if (sort && typeof sort === "string") {
    const desc = sort.startsWith("-");
    query = query.order(desc ? sort.slice(1) : sort, { ascending: !desc });
  }
  if (limit) query = query.limit(limit);
  return query;
}

function applyWhere(query: any, where: Row) {
  for (const [key, value] of Object.entries(where || {})) {
    if (value === undefined) continue;
    query = Array.isArray(value) ? query.in(key, value) : query.eq(key, value);
  }
  return query;
}

/**
 * Filters shared by page() and count():
 *   where  { col: value | value[] }   -> eq / in
 *   notIn  { col: value[] }           -> not in (skipped when the list is empty)
 *   gte / lte { col: value }          -> range bounds (e.g. dates)
 *   search { columns: [...], term }   -> ilike across text columns, OR-ed
 */
function applyFilters(query: any, opts: Row) {
  query = applyWhere(query, opts.where || {});
  for (const [key, values] of Object.entries(opts.notIn || {})) {
    const list = (values as unknown[]).filter((v) => v !== undefined && v !== null && v !== "");
    if (list.length) query = query.not(key, "in", `(${list.map((v) => `"${String(v).replace(/"/g, "")}"`).join(",")})`);
  }
  for (const [key, value] of Object.entries(opts.gte || {})) if (value !== undefined && value !== "") query = query.gte(key, value);
  for (const [key, value] of Object.entries(opts.lte || {})) if (value !== undefined && value !== "") query = query.lte(key, value);
  const term = String(opts.search?.term || "").trim();
  const columns: string[] = opts.search?.columns || [];
  if (term && columns.length) {
    // PostgREST `or` syntax: commas, parens and wildcards in the term would break the filter.
    const safe = term.replace(/[%,()*\\]/g, " ").trim();
    if (safe) query = query.or(columns.map((c) => `${c}.ilike.%${safe}%`).join(","));
  }
  return query;
}

/** Attach the role from user_roles so `user.role === "admin"` keeps working. */
async function withRoles(rows: Row[]): Promise<Row[]> {
  if (!rows.length) return rows;
  const ids = rows.map((r) => r["id"]).filter(Boolean);
  const { data } = await db().from("user_roles").select("user_id, role").in("user_id", ids);
  const byUser = new Map<string, string>();
  for (const r of data || []) {
    if (r.role === "admin") byUser.set(r.user_id, "admin");
    else if (!byUser.has(r.user_id)) byUser.set(r.user_id, r.role);
  }
  return rows.map((r) => ({
    ...r,
    role: byUser.get(r["id"]) || "user",
    is_verified: r["verification_status"] === "verified",
  }));
}

/**
 * Global config tables are read by several providers on every page load
 * (settings, currency, theme, i18n copy). They change rarely, so identical
 * reads within a short window share one in-flight request instead of each
 * component paying its own round-trip. Any write to the table clears it.
 */
const CACHEABLE = new Set(["site_settings", "themes", "categories", "brands", "pages", "contents", "shipping_methods", "payment_methods"]);
const READ_TTL = 60_000;
const readCache = new Map<string, { at: number; promise: Promise<Row[]> }>();

function clearReadCache(table?: string) {
  if (!table) return readCache.clear();
  for (const key of readCache.keys()) if (key.startsWith(`${table}|`)) readCache.delete(key);
}

function cachedRead(table: string, key: string, run: () => Promise<Row[]>) {
  if (!CACHEABLE.has(table)) return run();
  const cacheKey = `${table}|${key}`;
  const hit = readCache.get(cacheKey);
  if (hit && Date.now() - hit.at < READ_TTL) return hit.promise;
  const promise = run().catch((err) => {
    readCache.delete(cacheKey);
    throw err;
  });
  readCache.set(cacheKey, { at: Date.now(), promise });
  return promise;
}

/**
 * Auction columns only staff may read. Live updates never carry them (the
 * database hides them), so drop them if they do: every screen then behaves the
 * same whether or not 20270102000000_auctions_hide_private_columns.sql has run.
 */
const PRIVATE_AUCTION_COLUMNS = [
  "cost_price", "other_cost", "subscriber_ids", "winner_id", "highest_bidder_id", "winner_notified",
  "created_by", "hold_retry_minutes", "max_submissions_per_user", "max_submissions_per_request",
  "submission_cooldown_seconds",
];

function withoutPrivateColumns(row: Row): Row {
  const safe = { ...row };
  for (const column of PRIVATE_AUCTION_COLUMNS) delete safe[column];
  return safe;
}

function makeEntity(name: string) {
  const table = TABLES[name];
  if (!table) throw new Error(`Unknown entity: ${name}`);
  const isUser = name === "User";
  const isAuction = table === "auctions";
  // Bid history is only readable by signed-in users. Signed-out visitors get
  // empty results instead of a permission error that would break the page.
  const isBid = table === "bids";

  /**
   * Auctions are read through a view for each kind of visitor, because the
   * table's private columns (costs, participant ids) can't be read directly:
   * staff on /admin get every column, members get no costs and only their own
   * id, signed-out visitors get neither. Writes still go to the table.
   */
  async function source() {
    if (!isAuction) return table;
    const client = db();
    if (!(await hasSession(client))) return "auctions_public";
    return client === supabaseAdmin ? "auctions_staff" : "auctions_member";
  }

  /** True when the table needs a session the visitor does not have. */
  async function readBlocked() {
    if (!isBid) return false;
    return !(await hasSession(db()));
  }

  const finish = async (rows: Row[]) => {
    if (isAuction) {
      rows = rows.map((r) =>
        r && r["subscriber_count"] !== undefined && r["subscriber_ids"] === undefined
          ? { ...r, subscriber_ids: Array.from({ length: Number(r["subscriber_count"]) || 0 }, () => "") }
          : r,
      );
    }
    return isUser ? withRoles(rows) : rows;
  };

  return {
    table,
    async list(sort?: string | number, limit?: number) {
      if (await readBlocked()) return [] as Row[];
      return cachedRead(table, `list:${sort}:${limit}`, async () => {
        const { data, error } = await applySort(db().from(await source()).select("*"), sort, limit);
        if (error) throw error;
        return finish(data || []);
      });
    },
    /** Same as list() but transfers only the named columns. */
    async listFields(fields: string, sort?: string | number, limit?: number) {
      if (await readBlocked()) return [] as Row[];
      const { data, error } = await applySort(db().from(await source()).select(fields), sort, limit);
      if (error) throw error;
      return (data || []) as Row[];
    },
    /** Same as filter() but transfers only the named columns. */
    async filterFields(fields: string, where: Row = {}, sort?: string | number, limit?: number) {
      if (await readBlocked()) return [] as Row[];
      const query = applyWhere(db().from(await source()).select(fields), where);
      const { data, error } = await applySort(query, sort, limit);
      if (error) throw error;
      return (data || []) as Row[];
    },

    /**
     * Server-side pagination: only one page of rows crosses the wire and the
     * total row count comes from Postgres, so admin tables stay fast as the
     * dataset grows.
     *   page({ page: 1, pageSize: 25, where, notIn, gte, lte, sort, fields, search: { columns, term } })
     *   -> { rows, total, page, pageSize, pageCount }
     * See applyFilters for where / notIn / gte / lte / search.
     */
    async page(opts: Row = {}) {
      const pageNum = Math.max(1, Number(opts.page) || 1);
      const pageSize = Math.max(1, Number(opts.pageSize) || 25);
      if (await readBlocked()) return { rows: [] as Row[], total: 0, page: pageNum, pageSize, pageCount: 1 };
      let query = db().from(await source()).select(opts.fields || "*", { count: "exact" });
      query = applyFilters(query, opts);
      if (opts.sort) {
        const desc = String(opts.sort).startsWith("-");
        query = query.order(desc ? String(opts.sort).slice(1) : String(opts.sort), { ascending: !desc });
      }
      const from = (pageNum - 1) * pageSize;
      const { data, error, count } = await query.range(from, from + pageSize - 1);
      if (error) throw error;
      const rows = await finish(data || []);
      const total = Number(count || 0);
      return { rows, total, page: pageNum, pageSize, pageCount: Math.max(1, Math.ceil(total / pageSize)) };
    },

    /** Exact row count for the same filters page() takes, without fetching rows. */
    async count(opts: Row = {}) {
      if (await readBlocked()) return 0;
      const query = applyFilters(db().from(await source()).select("id", { count: "exact", head: true }), opts);
      const { count, error } = await query;
      if (error) throw error;
      return Number(count || 0);
    },


    async filter(where: Row = {}, sort?: string | number, limit?: number) {
      if (await readBlocked()) return [] as Row[];
      return cachedRead(table, `filter:${JSON.stringify(where)}:${sort}:${limit}`, async () => {
        const query = applyWhere(db().from(await source()).select("*"), where);
        const { data, error } = await applySort(query, sort, limit);
        if (error) throw error;
        return finish(data || []);
      });
    },

    async get(id: string) {
      const { data, error } = await db().from(await source()).select("*").eq("id", id).maybeSingle();
      if (error) throw error;
      if (!data) throw new Error("not_found");
      return (await finish([data]))[0];
    },
    async create(values: Row) {
      // Reading back a whole auction row would fail: some columns are private.
      const { data, error } = await db().from(table).insert(values).select(isAuction ? "id" : "*").single();
      if (error) throw error;
      clearReadCache(table);
      return isAuction ? { ...values, ...data } : data;
    },
    async update(id: string, values: Row) {
      const { data, error } = await db().from(table).update(values).eq("id", id).select(isAuction ? "id" : "*").single();
      if (error) throw error;
      clearReadCache(table);
      if (table === "profiles" || table === "user_roles") invalidateProfileCache();
      return isAuction ? { ...values, ...data } : data;
    },
    async delete(id: string) {
      const { error } = await db().from(table).delete().eq("id", id);
      if (error) throw error;
      clearReadCache(table);
      return { ok: true };
    },
    /**
     * Realtime: cb({ id, data, event, type }) — returns an unsubscribe function.
     *
     * opts.filter narrows the stream on the server (Supabase syntax, one column:
     * `auction_id=eq.<id>`, `id=in.(a,b)`), so the browser only receives the rows
     * it shows. opts.onReconnect runs when a dropped channel comes back, which is
     * the moment to re-fetch anything that may have been missed.
     *
     * Subscribers with the same table + filter share one channel.
     *
     * Auction events never include PRIVATE_AUCTION_COLUMNS: re-read the row when
     * a screen needs them (needsReread in @/lib/auctionRows).
     */
    subscribe(
      cb: (event: { id?: string; data: Row; event: string; type: string }) => void,
      opts: { filter?: string; onReconnect?: () => void } = {},
    ) {
      return subscribeShared(db(), table, opts.filter, { cb, onReconnect: opts.onReconnect });
    },
  };
}

/* ------------------------------- realtime ------------------------------- */

type RealtimeEvent = { id?: string; data: Row; event: string; type: string };
type Listener = { cb: (event: RealtimeEvent) => void; onReconnect?: (() => void) | undefined };
type SharedChannel = { listeners: Set<Listener>; channel: Row; client: Row; joined: boolean; dropped: boolean };

const REALTIME_TYPES: Record<string, string> = { INSERT: "create", UPDATE: "update", DELETE: "delete" };
const sharedChannels = new Map<string, SharedChannel>();

function subscribeShared(client: Row, table: string, filter: string | undefined, listener: Listener) {
  const area = client === supabaseAdmin ? "admin" : "site";
  const key = `${area}|${table}|${filter || "*"}`;
  let entry = sharedChannels.get(key);

  if (!entry) {
    const created: SharedChannel = { listeners: new Set(), channel: null, client, joined: false, dropped: false };
    created.channel = client
      .channel(`rt:${key}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table, ...(filter ? { filter } : {}) },
        (payload: Row) => {
          const raw = payload.new && Object.keys(payload.new).length ? payload.new : payload.old;
          const row = table === "auctions" ? withoutPrivateColumns(raw) : raw;
          const evt = String(payload.eventType || payload.type || "");
          clearReadCache(table);
          const event = { id: row?.id, data: row || {}, event: evt, type: REALTIME_TYPES[evt] || evt.toLowerCase() };
          for (const l of created.listeners) l.cb(event);
        },
      )
      .subscribe((status: string) => {
        if (status === "SUBSCRIBED") {
          // First join is the normal start; a later one means we were cut off.
          if (created.joined && created.dropped) for (const l of created.listeners) l.onReconnect?.();
          created.joined = true;
          created.dropped = false;
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
          created.dropped = true;
        }
      });
    sharedChannels.set(key, created);
    entry = created;
  }

  entry.listeners.add(listener);
  const owned = entry;
  return () => {
    owned.listeners.delete(listener);
    if (owned.listeners.size === 0 && sharedChannels.get(key) === owned) {
      sharedChannels.delete(key);
      owned.client.removeChannel(owned.channel);
    }
  };
}

/** Opens and closes a throwaway channel: resolves once live updates connect, rejects when they can't. */
function checkRealtime(timeoutMs = 8000): Promise<void> {
  const client = db();
  const channel = client.channel(`health:${crypto.randomUUID()}`);
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timed_out")), timeoutMs);
    channel.subscribe((status: string) => {
      if (status === "SUBSCRIBED") resolve();
      else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") reject(new Error(status.toLowerCase()));
      else return;
      clearTimeout(timer);
    });
  }).finally(() => {
    client.removeChannel(channel);
  });
}

const entityCache: Record<string, ReturnType<typeof makeEntity>> = {};
const entities = new Proxy({} as Record<string, ReturnType<typeof makeEntity>>, {
  get(_target, prop: string) {
    if (!entityCache[prop]) entityCache[prop] = makeEntity(prop);
    return entityCache[prop];
  },
  has(_t, prop: string) {
    return prop in TABLES;
  },
  ownKeys() {
    return Object.keys(TABLES);
  },
  getOwnPropertyDescriptor() {
    return { enumerable: true, configurable: true };
  },
});

/* --------------------------------- auth --------------------------------- */

type AuthClient = typeof supabase;

const unauthorized = (message = "Unauthorized") => Object.assign(new Error(message), { status: 401 });

/** Profile + staff role for whoever is signed in on `client`. */
async function loadProfile(client: AuthClient) {
  const { data: sessionData } = await client.auth.getSession();
  const authUser = sessionData?.session?.user;
  if (!authUser) throw unauthorized();

  const [{ data: profile }, { data: roles }] = await Promise.all([
    client.from("profiles").select("*").eq("id", authUser.id).maybeSingle(),
    client.from("user_roles").select("role").eq("user_id", authUser.id),
  ]);
  const isStaff = (roles || []).some((r: Row) => r.role === "admin");
  const staffRole = isStaff ? profile?.staff_role || (profile?.is_super ? "super_admin" : "admin") : null;
  const meta = (authUser.user_metadata || {}) as Row;

  return {
    ...(profile || {}),
    id: authUser.id,
    email: authUser.email || profile?.email || "",
    first_name: profile?.first_name ?? meta.first_name ?? "",
    last_name: profile?.last_name ?? meta.last_name ?? "",
    full_name: profile?.full_name || meta.full_name || "",
    country: profile?.country ?? meta.country ?? "",
    role: isStaff ? "admin" : "user",
    is_super: isStaff && !!profile?.is_super,
    staff_role: staffRole,
    verification_status: profile?.verification_status || "unverified",
    is_verified: profile?.verification_status === "verified",
    verification_note: profile?.verification_note || "",
    paused: !!profile?.paused,
    permissions: profile?.permissions || {},
    watched_auction_ids: profile?.watched_auction_ids || [],
    created_date: profile?.created_date || authUser.created_at,
  } as Row;
}

const PROFILE_TTL = 30_000;
let profileCache: { at: number; promise: Promise<Row> } | null = null;

export function invalidateProfileCache() {
  profileCache = null;
}

function currentProfile(): Promise<Row> {
  const t = Date.now();
  if (profileCache && t - profileCache.at < PROFILE_TTL) return profileCache.promise;
  const promise = loadProfile(supabase).catch((err) => {
    profileCache = null;
    throw err;
  });
  profileCache = { at: t, promise };
  return promise;
}

/* ----------------------------- session end ------------------------------ */
// A sign-out the person asked for (Log out button, suspended account) versus
// one that just happened (session expired or revoked). Only the second shows
// "your session has expired". The customer mark lives in localStorage so a
// log-out in one tab isn't reported as an expiry in the others.

const CUSTOMER_SIGNOUT_MARK = "bidkita-signout-at";
const INTENTIONAL_WINDOW_MS = 10_000;
let adminSignOutAt = 0;

function markCustomerSignOut() {
  try {
    window.localStorage.setItem(CUSTOMER_SIGNOUT_MARK, String(Date.now()));
  } catch {
    /* storage unavailable: worst case an intentional sign-out reads as expired */
  }
}

/** True when the customer sign-out that just happened was requested. */
export function customerSignOutWasIntentional() {
  try {
    const at = Number(window.localStorage.getItem(CUSTOMER_SIGNOUT_MARK) || 0);
    return Date.now() - at < INTENTIONAL_WINDOW_MS;
  } catch {
    return false;
  }
}

/** True when the staff sign-out that just happened was requested in this tab. */
export function adminSignOutWasIntentional() {
  return Date.now() - adminSignOutAt < INTENTIONAL_WINDOW_MS;
}

/** Network trouble or a server error is not proof that the session is dead. */
function isTransientAuthError(error: Row) {
  const status = Number(error?.status ?? 0);
  return error?.name === "AuthRetryableFetchError" || status === 0 || status >= 500;
}

const auth = {
  async me() {
    return currentProfile();
  },
  async isAuthenticated() {
    const { data } = await supabase.auth.getSession();
    return !!data.session;
  },
  /** No-op: supabase-js manages the session itself. */
  setToken(_token?: string) {},
  async loginViaEmailPassword(email: string, password: string) {
    const { data, error } = await supabase.auth.signInWithPassword({ email, password, options: await captchaOption() });
    if (error) throw captchaError(error);
    invalidateProfileCache();
    return data;
  },
  async register({
    email,
    password,
    firstName,
    lastName,
    country,
    countryCode,
    phone,
    marketingEmails,
  }: {
    email: string;
    password: string;
    firstName?: string;
    lastName?: string;
    country?: string;
    countryCode?: string;
    phone?: string;
    phoneCountryCode?: string;
    phoneNumber?: string;
    marketingEmails?: boolean;
  }) {
    const fullName = [firstName, lastName].filter(Boolean).join(" ").trim();
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        ...(await captchaOption()),
        emailRedirectTo: `${window.location.origin}/`,
        data: {
          first_name: firstName || null,
          last_name: lastName || null,
          full_name: fullName || null,
          country: country || null,
          country_code: countryCode || null,
          phone: phone || null,
          marketing_emails: !!marketingEmails,
        },
      },
    });
    if (error) throw captchaError(error);
    // Supabase answers a sign-up for an email that already has an account
    // with a user that has no identities (and no error), to avoid revealing
    // which emails exist. Without this check the page would wait for a code
    // that is never sent.
    if (!data?.session && data?.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
      throw Object.assign(new Error("An account with this email already exists. Sign in instead, or reset your password."), {
        status: 409,
        code: "email_taken",
      });
    }
    return data;
  },
  async verifyOtp({ email, otpCode }: { email: string; otpCode: string }) {
    const { data, error } = await supabase.auth.verifyOtp({ email, token: otpCode, type: "email" });
    if (error) throw error;
    return { access_token: data.session?.access_token, ...data };
  },
  async resendOtp(email: string) {
    const { error } = await supabase.auth.resend({ type: "signup", email, options: await captchaOption() });
    if (error) throw captchaError(error);
    return { ok: true };
  },
  async resetPasswordRequest(email: string) {
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      ...(await captchaOption()),
      redirectTo: `${window.location.origin}/reset-password`,
    });
    if (error) throw captchaError(error);
    return { ok: true };
  },
  async resetPassword({ newPassword }: { resetToken?: string; newPassword: string }) {
    const { data: sess } = await supabase.auth.getSession();
    if (!sess.session) throw unauthorized("recovery_link_expired");
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) throw error;
    return { ok: true };
  },
  /** Re-authenticate with the current password, then set a new one. */
  async changePassword({ currentPassword, newPassword }: { userId?: string; currentPassword: string; newPassword: string }) {
    // The account of the current area: on /admin that is the staff login, which
    // can be a different account from a member signed in on the same browser.
    const { auth } = db();
    const { data: sess } = await auth.getSession();
    const email = sess.session?.user?.email;
    if (!email) throw unauthorized("not_signed_in");
    const reauth = await auth.signInWithPassword({ email, password: currentPassword, options: await captchaOption() });
    if (reauth.error) {
      const refused = captchaError(reauth.error);
      throw refused.code === "captcha_failed" ? refused : unauthorized("invalid_current_password");
    }
    const { error } = await auth.updateUser({ password: newPassword });
    if (error) throw Object.assign(new Error(error.message), { status: 422, code: error.code, reasons: (error as Row)["reasons"] });
    return { ok: true };
  },
  async loginWithProvider(_provider: string, _returnTo?: string): Promise<{ redirected: boolean }> {
    throw new Error("Social sign-in is not set up yet. Please use email and password.");
  },
  /** Staff-only columns are ignored by the database (protect_profile_columns). */
  async updateMe(patch: Row) {
    const { data: sessionData } = await supabase.auth.getSession();
    const id = sessionData?.session?.user?.id;
    if (!id) throw unauthorized();
    const blocked = ["id", "email", "role", "created_date", "updated_date", "is_verified"];
    const values = Object.fromEntries(Object.entries(patch || {}).filter(([k]) => !blocked.includes(k)));
    if (Object.keys(values).length) {
      const { error } = await supabase.from("profiles").update(values).eq("id", id);
      if (error) throw error;
    }
    invalidateProfileCache();
    return currentProfile();
  },
  async logout(redirectTo?: string) {
    invalidateProfileCache();
    markCustomerSignOut();
    await supabase.auth.signOut({ scope: "local" });
    if (redirectTo) window.location.href = redirectTo;
    return { ok: true };
  },
  redirectToLogin(returnTo?: string) {
    const dest = safePath(returnTo);
    window.location.href = dest && dest !== "/" ? `/login?returnTo=${encodeURIComponent(dest)}` : "/login";
  },
  /** Subscribe to identity transitions. Returns an unsubscribe function. */
  onAuthStateChange(callback: (event: string) => void) {
    const { data } = supabase.auth.onAuthStateChange((event) => {
      if (event !== "SIGNED_IN" && event !== "SIGNED_OUT" && event !== "USER_UPDATED") return;
      invalidateProfileCache();
      // Run outside the auth lock so callbacks may call supabase again.
      setTimeout(() => callback(event), 0);
    });
    return () => data.subscription.unsubscribe();
  },
};

/** Only allow same-origin relative destinations. */
function safePath(value?: string) {
  if (!value) return "";
  try {
    const url = new URL(value, window.location.origin);
    if (url.origin !== window.location.origin) return "";
    return url.pathname + url.search + url.hash;
  } catch {
    return "";
  }
}

/* ------------------------------ admin auth ------------------------------ */

// Staff session for /admin, on its own client (see src/lib/supabase.ts).
// Only accounts with a role in public.user_roles get in.
const adminAuth = {
  async me() {
    const profile = await loadProfile(supabaseAdmin);
    if (!profile.staff_role) throw unauthorized("not_staff");
    return profile;
  },
  async isAuthenticated() {
    const { data } = await supabaseAdmin.auth.getSession();
    return !!data.session;
  },
  async login(email: string, password: string) {
    const { error } = await supabaseAdmin.auth.signInWithPassword({ email, password, options: await captchaOption() });
    if (error) throw captchaError(error);
    return loadProfile(supabaseAdmin);
  },
  async logout() {
    adminSignOutAt = Date.now();
    await supabaseAdmin.auth.signOut({ scope: "local" });
    return { ok: true };
  },
};

async function myAdminCapabilities() {
  const none = { is_admin: false, is_super: false, capabilities: [], staff_role: null };
  const { data: sess } = await supabaseAdmin.auth.getSession();
  if (!sess.session) return none;
  const { data, error } = await supabaseAdmin.rpc("my_staff_access");
  if (error || !data?.is_admin) return none;
  return data;
}

/* ------------------------------- functions ------------------------------ */

const functions = {
  /**
   * Server actions run in the "api" Edge Function (supabase/functions/api).
   * Calls carry the session of the current area (staff on /admin).
   * Mirrors the old response shape: { data, status }.
   */
  async invoke(name: string, payload: Row = {}) {
    if (name === "myAdminCapabilities") return { data: await myAdminCapabilities(), status: 200 };
    const client = db();
    const call = () => client.functions.invoke("api", { body: { name, payload } });
    let { data, error } = await call();
    // 401 = the server no longer accepts this session. Try one refresh; if the
    // auth server refuses it too, the session is over: sign out locally so the
    // app shows "session expired" instead of a generic error.
    // The function always answers HTTP 200 with the real status in the body
    // ({ data, status }), so a 401 shows up there, not as an HTTP error.
    const rejected = (e: Row, d: Row) => e?.context?.status === 401 || (!e && d?.status === 401);
    if (rejected(error, data) && (await hasSession(client))) {
      const { error: refreshError } = await client.auth.refreshSession();
      if (!refreshError) {
        ({ data, error } = await call());
      } else if (!isTransientAuthError(refreshError)) {
        await client.auth.signOut({ scope: "local" });
        return { data: { error: "session_expired" }, status: 401 };
      }
    }
    if (error) return { data: { error: error.message || "Request failed" }, status: 500 };
    return { data: data?.data ?? {}, status: data?.status ?? 200 };
  },
};

/** Call a Postgres function directly (row-level security applies). */
async function rpc(name: string, args: Row = {}) {
  const { data, error } = await db().rpc(name, args);
  if (error) throw error;
  return data;
}

export const base44 = {
  entities,
  auth,
  adminAuth,
  functions,
  rpc,
  checkRealtime,
  integrations: {
    Core: {
      async SendEmail(args: { to: string; subject: string; body: string }) {
        const res = await functions.invoke("sendEmail", args);
        if (res.data?.["error"]) throw new Error(res.data["error"]);
        return res.data;
      },
    },
  },
};

export default base44;
