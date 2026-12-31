/* =============================================================================
   Brands: per-store keys, allowed domains, limits and usage (super-admin only)
   -----------------------------------------------------------------------------
   This is the management half. The other half is lib/brands.js in the Pear repo:
   it checks the key and the domain on every store page and counts the calls. Both
   read the same two tables in the APP Supabase project, created by Pear's
   archive/supabase_setup_v17.sql (brands, brand_usage).

   An edit here reaches the live rooms within about 30 seconds (their brand list is
   cached). A rotated key stops opening NEW sessions at once; a shopper already in a
   room keeps their signed pass until it ends, 30 minutes at most.
   ============================================================================= */
import { detectColor } from "./detect-color.js";
import crypto from "node:crypto";

export const USAGE_DAYS = 30;
/* What the monthly limit counts. Lockstep: Pear lib/brands.js LIMIT_KINDS. */
export const LIMIT_KINDS = ["live_session", "photo_tryon"];
const MAX_DOMAINS = 30;
const PAGE = 1000;   // the REST API never returns more rows than this in one answer

/* Hosts many unrelated sites share. Allowing one of these bare would let every shop on the
   platform use the brand's key; a shop's own address on it (fox.myshopify.com) is fine. */
const SHARED_HOSTS = new Set([
  "myshopify.com", "vercel.app", "netlify.app", "github.io", "pages.dev", "workers.dev", "web.app",
  "wixsite.com", "wordpress.com", "webflow.io", "herokuapp.com", "onrender.com",
  "co.il", "org.il", "net.il", "ac.il", "gov.il", "muni.il", "co.uk", "org.uk", "com.au", "co.nz", "com.br", "co.za", "com.tr",
]);

export class BrandInputError extends Error {}

/** "https://WWW.Fox.co.il/x" -> "fox.co.il"; "" when it is not a host.
    Lockstep: Pear lib/brands.js normalizeDomain. */
export function normalizeDomain(raw) {
  let s = String(raw == null ? "" : raw).trim().toLowerCase();
  if (!s) return "";
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/^\*\./, "");
  let host;
  try { host = new URL("http://" + s).hostname; } catch { return ""; }
  host = host.replace(/\.$/, "").replace(/^www\./, "");
  if (host === "localhost") return host;
  return /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/.test(host) ? host : "";
}

export function cleanDomains(input) {
  if (!Array.isArray(input)) throw new BrandInputError("רשימת הדומיינים אינה תקינה.");
  const out = [];
  for (const raw of input) {
    if (!String(raw ?? "").trim()) continue;
    const d = normalizeDomain(raw);
    if (!d) throw new BrandInputError(`"${String(raw).slice(0, 80)}" אינו דומיין תקין.`);
    if (SHARED_HOSTS.has(d)) throw new BrandInputError(`"${d}" משותף להרבה אתרים. יש להזין את הכתובת המלאה של החנות.`);
    if (!out.includes(d)) out.push(d);
  }
  if (out.length > MAX_DOMAINS) throw new BrandInputError(`אפשר עד ${MAX_DOMAINS} דומיינים למותג.`);
  return out;
}

export function cleanName(input) {
  const name = String(input ?? "").trim();
  if (!name || name.length > 80) throw new BrandInputError("יש להזין שם מותג, עד 80 תווים.");
  return name;
}

/** The store_name the room writes on this brand's sessions (the dashboard's store filter).
    null / "" = not linked: the brand's sessions are not counted here. */
export function cleanStore(input) {
  const v = String(input ?? "").trim();
  if (!v) return null;
  if (v.length > 80) throw new BrandInputError("שם החנות בדשבורד עד 80 תווים.");
  return v;
}

/** null / "" = no limit. */
export function cleanLimit(input) {
  if (input === null || input === undefined || input === "") return null;
  const n = Number(input);
  if (!Number.isInteger(n) || n < 0 || n > 100_000_000) throw new BrandInputError("המגבלה החודשית חייבת להיות מספר שלם, או ריקה.");
  return n;
}

/** A brand as the admin's screens get it: never the key itself, only enough of it to tell two apart.
    The whole key leaves through reveal() alone, and server.js puts a passkey check in front of that. */
export const withoutKey = ({ public_key: key, ...brand }) => ({ ...brand, key_hint: key ? String(key).slice(0, 7) : null });

export const newPublicKey = () => "pk_" + crypto.randomBytes(16).toString("hex");

const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/** The last `days` days, newest first, every day present: [{ day, kinds: {kind: n} }]. */
export function usageByDay(rows, nowMs, days = USAGE_DAYS) {
  const out = [], byDay = new Map();
  for (let i = 0; i < days; i++) {
    const row = { day: utcDay(nowMs - i * 86_400_000), kinds: {} };
    out.push(row); byDay.set(row.day, row);
  }
  for (const r of rows) {
    const row = byDay.get(String(r.day).slice(0, 10));
    if (row) row.kinds[r.kind] = (row.kinds[r.kind] || 0) + Number(r.count || 0);
  }
  return out;
}

/** The brand's colour, "#rrggbb"; null / "" = not set (the widget then reads the cart button's). */
export function cleanColor(input) {
  const v = String(input ?? "").trim().toLowerCase();
  if (!v) return null;
  if (!/^#[0-9a-f]{6}$/.test(v)) throw new BrandInputError("צבע המותג בפורמט ‎#rrggbb, או ריק.");
  return v;
}

const COLUMNS = "*";   // brands.color arrives with supabase_setup_v19.sql; "*" works before and after
const noColorColumn = (error) => !!error && (error.code === "PGRST204" || error.code === "42703") && /color/.test(error.message || "");
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The express handlers. `getClient` returns the service-role client of the APP project. */
/** The store's measurements: sessions, distinct shoppers, sessions per shopper, and the
    sessions of each of the last USAGE_DAYS days (newest first, every day present). */
export function sessionStats(rows, nowMs, truncated = false, days = USAGE_DAYS) {
  const byDay = new Map(), users = new Set();
  const series = [];
  for (let i = 0; i < days; i++) {
    const row = { day: utcDay(nowMs - i * 86_400_000), sessions: 0 };
    series.push(row); byDay.set(row.day, row);
  }
  for (const r of rows) {
    if (r.user_id) users.add(r.user_id);
    const row = byDay.get(utcDay(Date.parse(r.created_at)));
    if (row) row.sessions += 1;
  }
  const sessions = series.reduce((n, d) => n + d.sessions, 0);
  // Per shopper: how many sessions, and the last one. Anonymous sessions count only in the totals.
  const perUser = new Map(), weekAgo = nowMs - 7 * 86_400_000;
  let last = null, active7 = new Set();
  const sizes = new Map(), garments = new Map();
  for (const r of rows) {
    const t = Date.parse(r.created_at);
    if (r.user_id) perUser.set(r.user_id, (perUser.get(r.user_id) || 0) + 1);
    if (r.user_id && t >= weekAgo) active7.add(r.user_id);
    if (!last || t > last) last = t;
    if (r.size) sizes.set(r.size, (sizes.get(r.size) || 0) + 1);
    if (r.garment_name) garments.set(r.garment_name, (garments.get(r.garment_name) || 0) + 1);
  }
  const repeaters = [...perUser.values()].filter((n) => n > 1).length;
  const top = (m, k = 5) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, k).map(([name, count]) => ({ name, count }));
  return {
    sessions,
    users: users.size,
    per_user: users.size ? Math.round((sessions / users.size) * 10) / 10 : null,
    active_7d: active7.size,
    repeat_rate: users.size ? Math.round((repeaters / users.size) * 100) : null,
    last_session_at: last ? new Date(last).toISOString() : null,
    top_sizes: top(sizes),
    top_garments: top(garments),
    days: series,
    truncated,
  };
}

export function createBrandHandlers({ getClient, now = Date.now, log = console, detect = detectColor }) {
  const isMissing = (error) => error.code === "42P01" || error.code === "PGRST205";
  function check({ data, error }) {
    if (!error) return data;
    const e = new Error(error.message);
    e.missingTable = isMissing(error);
    e.missingColumn = error.code === "42703" && /store_name/.test(error.message || "");
    e.missingColor = noColorColumn(error);
    throw e;
  }

  const handler = (run) => async (req, res) => {
    res.set("Cache-Control", "no-store, no-cache, must-revalidate");
    try { await run(req, res); }
    catch (err) {
      if (err instanceof BrandInputError) return res.status(400).json({ ok: false, error: "invalid", message: err.message });
      if (err.missingColor) {
        return res.status(503).json({ ok: false, error: "missing_color", missingColumn: true,
          message: "עמודת צבע המותג עדיין לא נוספה. יש להריץ את supabase_setup_v19.sql בפרויקט ה-Supabase של האפליקציה." });
      }
      if (err.missingColumn) {
        return res.status(503).json({ ok: false, error: "missing_column", missingColumn: true,
          message: "עמודת שם החנות עדיין לא נוספה. יש להריץ את supabase_setup_v18.sql בפרויקט ה-Supabase של האפליקציה." });
      }
      if (err.missingTable) {
        return res.status(503).json({ ok: false, error: "missing_table", missingTable: true,
          message: "טבלאות המותגים עדיין לא נוצרו. יש להריץ את supabase_setup_v17.sql בפרויקט ה-Supabase של האפליקציה." });
      }
      log.error("[admin/brands]", err?.message);
      res.status(500).json({ ok: false, error: "failed", message: "הפעולה נכשלה. אפשר לנסות שוב." });
    }
  };

  const idOf = (req) => {
    if (!UUID.test(req.params.id || "")) throw new BrandInputError("מזהה מותג לא תקין.");
    return req.params.id;
  };
  const oneOr404 = (rows, res) => {
    if (rows && rows.length) return rows[0];
    res.status(404).json({ ok: false, error: "not_found", message: "המותג לא נמצא." });
    return null;
  };

  /** Try-ons this calendar month (UTC, as the guard counts them), per brand id. */
  async function monthTotals() {
    const from = utcDay(now()).slice(0, 7) + "-01", totals = {};
    for (let at = 0; ; at += PAGE) {
      const rows = check(await getClient().from("brand_usage").select("brand_id,count")
        .gte("day", from).in("kind", LIMIT_KINDS)
        .order("brand_id").order("day").order("kind").range(at, at + PAGE - 1)) || [];
      for (const r of rows) totals[r.brand_id] = (totals[r.brand_id] || 0) + Number(r.count || 0);
      if (rows.length < PAGE) return totals;
    }
  }

  /** The last UTC day the key was used on, or null. Counted since brand_usage exists (2026-12-22). */
  async function lastUsed(id) {
    const rows = check(await getClient().from("brand_usage").select("day").eq("brand_id", id).order("day", { ascending: false }).range(0, 0)) || [];
    return rows[0]?.day || null;
  }

  return {
    /* The key itself, for someone who has just passed the passkey check for this very request. */
    reveal: handler(async (req, res) => {
      const id = idOf(req);
      const brand = oneOr404(check(await getClient().from("brands").select("public_key").eq("id", id)), res);
      if (!brand) return;
      log.log(`[admin/brands] ${req.adminEmail} opened the key of ${id}`);
      res.json({ ok: true, public_key: brand.public_key });
    }),

    list: handler(async (_req, res) => {
      const brands = check(await getClient().from("brands").select(COLUMNS).order("created_at", { ascending: true })) || [];
      const [totals, used] = await Promise.all([monthTotals(), Promise.all(brands.map((b) => lastUsed(b.id)))]);
      res.json({ ok: true, brands: brands.map((b, i) => ({ ...withoutKey(b), month_tryons: totals[b.id] || 0, last_used: used[i] })) });
    }),

    create: handler(async (req, res) => {
      const body = req.body || {};
      const row = {
        name: cleanName(body.name),
        allowed_domains: cleanDomains(body.allowed_domains ?? []),
        monthly_limit: cleanLimit(body.monthly_limit),
        store_name: cleanStore(body.store_name),
        public_key: newPublicKey(),
      };
      /* No colour given: read it off the store's own site. A miss leaves it unset. */
      const color = cleanColor(body.color) || (row.allowed_domains[0] ? await detect(row.allowed_domains[0]) : null);
      const insert = (r) => getClient().from("brands").insert(r).select(COLUMNS);
      let saved = await insert(color ? { ...row, color } : row);
      if (color && noColorColumn(saved.error)) saved = await insert(row);
      const brand = check(saved)[0];
      log.log(`[admin/brands] ${req.adminEmail} created ${brand.id}`);
      res.status(201).json({ ok: true, brand: { ...withoutKey(brand), month_tryons: 0, last_used: null } });
    }),

    /* Only the fields sent are changed. The key is never settable - it is rotated. */
    /* The colour of the brand's site, for the admin to show and save. Changes nothing itself. */
    detectColor: handler(async (req, res) => {
      const brand = oneOr404(check(await getClient().from("brands").select("allowed_domains").eq("id", idOf(req))), res);
      if (!brand) return;
      const domain = (brand.allowed_domains || [])[0];
      res.json({ ok: true, color: domain ? await detect(domain) : null });
    }),

    update: handler(async (req, res) => {
      const id = idOf(req), body = req.body || {}, patch = {};
      if ("name" in body) patch.name = cleanName(body.name);
      if ("allowed_domains" in body) patch.allowed_domains = cleanDomains(body.allowed_domains);
      if ("monthly_limit" in body) patch.monthly_limit = cleanLimit(body.monthly_limit);
      if ("store_name" in body) patch.store_name = cleanStore(body.store_name);
      if ("color" in body) patch.color = cleanColor(body.color);
      if ("active" in body) {
        if (typeof body.active !== "boolean") throw new BrandInputError("ערך הפעלה לא תקין.");
        patch.active = body.active;
      }
      if (!Object.keys(patch).length) throw new BrandInputError("אין מה לשמור.");
      const brand = oneOr404(check(await getClient().from("brands").update(patch).eq("id", id).select(COLUMNS)), res);
      if (!brand) return;
      log.log(`[admin/brands] ${req.adminEmail} updated ${id}: ${Object.keys(patch).join(",")}`);
      res.json({ ok: true, brand: withoutKey(brand) });
    }),

    /* Permanent: the row goes, and its usage counts with it (ON DELETE CASCADE, v17). The
       measurements in `sessions` stay. The name must be sent, so a stray call deletes nothing. */
    remove: handler(async (req, res) => {
      const id = idOf(req);
      const brand = oneOr404(check(await getClient().from("brands").select("id,name").eq("id", id)), res);
      if (!brand) return;
      if (String((req.body || {}).confirm || "").trim() !== brand.name) {
        throw new BrandInputError("כדי למחוק יש להקליד את שם המותג בדיוק.");
      }
      check(await getClient().from("brands").delete().eq("id", id).select("id"));
      log.log(`[admin/brands] ${req.adminEmail} deleted ${id}`);
      res.json({ ok: true });
    }),

    rotate: handler(async (req, res) => {
      const id = idOf(req);
      const brand = oneOr404(check(await getClient().from("brands").update({ public_key: newPublicKey() }).eq("id", id).select(COLUMNS)), res);
      if (!brand) return;
      log.log(`[admin/brands] ${req.adminEmail} rotated the key of ${id}`);
      res.json({ ok: true, brand: withoutKey(brand) });
    }),

    usage: handler(async (req, res) => {
      const id = idOf(req), t = now();
      const rows = check(await getClient().from("brand_usage").select("day,kind,count")
        .eq("brand_id", id).gte("day", utcDay(t - (USAGE_DAYS - 1) * 86_400_000))) || [];
      res.json({ ok: true, days: usageByDay(rows, t) });
    }),

    /* The store's sessions (measurements) for the last USAGE_DAYS, from the APP's sessions table,
       matched on the brand's store_name. Read-only. */
    stats: handler(async (req, res) => {
      const id = idOf(req), t = now();
      const brand = oneOr404(check(await getClient().from("brands").select("id,name,store_name").eq("id", id)), res);
      if (!brand) return;
      const store = brand.store_name || brand.name;   // the rule Pear tags sessions with
      const since = new Date(t - (USAGE_DAYS - 1) * 86_400_000);
      since.setUTCHours(0, 0, 0, 0);
      const rows = check(await getClient().from("sessions").select("user_id,created_at,size,garment_name")
        .eq("store_name", store).gte("created_at", since.toISOString()).limit(PAGE)) || [];
      res.json({ ok: true, linked: true, store_name: store,
        stats: sessionStats(rows, t, rows.length >= PAGE) });
    }),
  };
}
