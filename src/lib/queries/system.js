import { queryOptions, useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { ADMIN_STALE } from "./admin";
import { adminKeys, configKeys } from "./keys";

/* ------------------------------- overview ------------------------------- */

const COUNTED = { auctions: "Auction", bids: "Bid", users: "User", transactions: "WalletTransaction", fulfilment: "Fulfilment", support: "SupportTicket" };

/** Row counts (counted in Postgres, no rows transferred) and the global settings row. */
export const systemOverviewQuery = () =>
  queryOptions({
    queryKey: adminKeys.systemOverview(),
    queryFn: async () => {
      const [settings, ...totals] = await Promise.all([
        base44.entities.SiteSettings.list(),
        ...Object.values(COUNTED).map((entity) => base44.entities[entity].count()),
      ]);
      return {
        counts: Object.fromEntries(Object.keys(COUNTED).map((key, i) => [key, totals[i]])),
        settings: settings?.find((row) => row.key === "global") || null,
      };
    },
    staleTime: ADMIN_STALE,
  });

export const useSystemOverview = () => useQuery(systemOverviewQuery());

export function useSetMaintenance() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ settings, on }) =>
      settings
        ? base44.entities.SiteSettings.update(settings.id, { maintenance_mode: on })
        : base44.entities.SiteSettings.create({ key: "global", maintenance_mode: on }),
    onSuccess: (settings) => {
      qc.setQueryData(systemOverviewQuery().queryKey, (prev) => (prev ? { ...prev, settings } : prev));
      // Settings shows the same switch.
      qc.setQueryData(adminKeys.settings(), settings);
      qc.invalidateQueries({ queryKey: configKeys.settings() });
      qc.invalidateQueries({ queryKey: adminKeys.systemCheck("auctions") });
    },
  });
}

/* ---------------------------- Telegram alerts ---------------------------- */

const invokeTelegram = async (name) => {
  const { data } = await base44.functions.invoke(name, {});
  if (data?.error) throw new Error(data.error);
  return data;
};

/** { configured, channel, problem, last_sent_at, waiting }. The bot token never reaches the browser. */
export const useTelegramStatus = () =>
  useQuery({ queryKey: adminKeys.telegram(), queryFn: () => invokeTelegram("telegramStatus"), staleTime: ADMIN_STALE });

export function useTelegramTest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => invokeTelegram("telegramTest"),
    onSettled: () => qc.invalidateQueries({ queryKey: adminKeys.telegram() }),
  });
}

/** Switch one alert on or off (site_settings.tg_alert_*). */
export function useSetTelegramAlert() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ settings, field, on }) => base44.entities.SiteSettings.update(settings.id, { [field]: on }),
    onSuccess: (settings) => {
      qc.setQueryData(systemOverviewQuery().queryKey, (prev) => (prev ? { ...prev, settings } : prev));
      qc.setQueryData(adminKeys.settings(), settings);
    },
  });
}

/* -------------------------------- checks -------------------------------- */
// Each check really tries the thing it reports on, and resolves to
// { state: "ok" | "warn" | "down" | "off" | "paused", detail }.

const SLOW_MS = 3000;
const GIVE_UP_MS = 10_000;
/** Maintenance pauses the clocks, so a passed time doesn't mean anything then. */
const isMaintenanceOn = async () =>
  !!(await base44.entities.SiteSettings.list())?.find((row) => row.key === "global")?.maintenance_mode;

/** The auction job runs every minute; anything later than this means it was missed. */
const LATE_MS = 3 * 60_000;

const withTimeout = (promise) => {
  let timer;
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timed_out")), GIVE_UP_MS); });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
};

async function timed(run) {
  const started = performance.now();
  await withTimeout(run());
  const ms = Math.round(performance.now() - started);
  return ms > SLOW_MS
    ? { state: "warn", detail: `Slow: answered in ${(ms / 1000).toFixed(1)} s` }
    : { state: "ok", detail: `Answered in ${ms} ms` };
}

const CHECKS = {
  database: {
    down: "Not answering",
    run: () => timed(() => base44.entities.Auction.count()),
  },
  server: {
    down: "Not answering. Joining, bidding and payments won't work.",
    // No action has this name: a "not found" answer proves the function is up, and nothing is changed.
    run: () => timed(async () => {
      const { status } = await base44.functions.invoke("healthCheck", {});
      if (status === 401 || status >= 500) throw new Error("unavailable");
    }),
  },
  realtime: {
    down: "Can't connect. Pages still work, but refresh more slowly.",
    run: () => timed(() => base44.checkRealtime()),
  },
  auctions: {
    down: "Couldn't check the auctions",
    run: async () => {
      if (await withTimeout(isMaintenanceOn())) return { state: "paused", detail: "Clocks are stopped for maintenance" };
      const limit = new Date(Date.now() - LATE_MS).toISOString();
      const late = (where, column) =>
        base44.entities.Auction.page({ where, lte: { [column]: limit }, fields: "id, title", pageSize: 1, sort: column });
      const [starts, ends] = await withTimeout(Promise.all([
        late({ status: "open" }, "scheduled_start_time"),
        late({ status: "live" }, "end_time"),
      ]));
      const total = starts.total + ends.total;
      if (!total) return { state: "ok", detail: "No auction is late to start or end" };
      const first = (ends.rows[0] || starts.rows[0])?.title;
      return { state: "down", detail: `${total} late to start or end${first ? `, including "${first}"` : ""}` };
    },
  },
  emails: {
    down: "Couldn't check the announcements",
    run: async () => {
      try {
        const sending = await withTimeout(
          base44.entities.EmailCampaign.filterFields("id, last_error", { status: "sending" }, "-created_date", 50),
        );
        const held = sending.find((c) => c.last_error);
        if (held) return { state: "warn", detail: held.last_error };
        return { state: "ok", detail: sending.length ? `${sending.length} being sent now` : "Nothing waiting to be sent" };
      } catch (e) {
        // The table arrives with the email_campaigns migration.
        if (e?.code === "PGRST205" || e?.code === "42P01") return { state: "off", detail: "Not set up on the server yet" };
        throw e;
      }
    },
  },
};

const checkQuery = (id) =>
  queryOptions({
    queryKey: adminKeys.systemCheck(id),
    queryFn: () => CHECKS[id].run().catch(() => ({ state: "down", detail: CHECKS[id].down })),
    staleTime: ADMIN_STALE,
    refetchInterval: 60_000,
  });

/** One result per id (undefined until its first answer), re-checked every minute while the page is open. */
export function useSystemChecks(ids) {
  return useQueries({
    queries: ids.map(checkQuery),
    combine: (results) => ({
      results: results.map((r) => r.data),
      checking: results.some((r) => r.isFetching),
      checkedAt: Math.max(0, ...results.map((r) => r.dataUpdatedAt)),
    }),
  });
}
