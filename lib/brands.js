/* =============================================================================
   PEAR admin - brands: create, edit, rotate the key, read the usage
   -----------------------------------------------------------------------------
   The rows Pear's own server reads (Pear/lib/brands.js): a store's public key, the
   domains that may embed the fitting room, on/off, and the monthly limit. Super-admin
   only - server.js mounts these behind requireAdminAuth + requireSuperAdmin.

   Tables: supabase_setup_v11.sql, in the APP project. Until it runs, the list answers
   { missingTable: true } and the screen says so.
   ============================================================================= */
import crypto from "node:crypto";
import { hostMatches, normalizeDomain } from "./brand-domains.js";

export const USAGE_DAYS = 30;
const MAX_DOMAINS = 50, MAX_LIMIT = 2_000_000_000;   // the column is a 32-bit integer
const COLUMNS = "id,name,public_key,allowed_domains,active,monthly_limit,created_at";

export const newPublicKey = () => "pk_" + crypto.randomBytes(16).toString("hex");

/* The editable fields of a request body -> { fields } or { error } (a code the screen words).
   Only what was sent is returned, so a PATCH of one field never touches another. */
export function brandFields(body, { creating = false } = {}) {
  const b = body && typeof body === "object" ? body : {}, fields = {};
  if (creating || b.name !== undefined) {
    const name = typeof b.name === "string" ? b.name.trim() : "";
    if (!name || name.length > 80) return { error: "bad_name" };
    fields.name = name;
  }
  if (creating || b.allowed_domains !== undefined) {
    const list = b.allowed_domains === undefined ? [] : b.allowed_domains;
    if (!Array.isArray(list) || list.length > MAX_DOMAINS) return { error: "bad_domain", detail: "" };
    const domains = [];
    for (const raw of list) {
      const d = normalizeDomain(raw);
      if (!d) return { error: "bad_domain", detail: String(raw).slice(0, 100) };
      if (!domains.includes(d)) domains.push(d);
    }
    fields.allowed_domains = domains;
  }
  if (b.active !== undefined) {
    if (typeof b.active !== "boolean") return { error: "bad_active" };
    fields.active = b.active;
  }
  if (b.monthly_limit !== undefined) {
    const n = b.monthly_limit;
    if (n !== null && !(Number.isInteger(n) && n >= 0 && n <= MAX_LIMIT)) return { error: "bad_limit" };
    fields.monthly_limit = n;
  }
  return Object.keys(fields).length ? { fields } : { error: "nothing_to_change" };
}

/* brand id -> names of other brands covering one of its domains. An embed with no key is
   matched by domain only when exactly one brand covers it, so an overlap needs keys. */
export function domainOverlaps(brands) {
  const out = {};
  for (const a of brands) {
    const names = brands.filter((b) => b.id !== a.id && a.allowed_domains.some((x) =>
      b.allowed_domains.some((y) => hostMatches(x, y) || hostMatches(y, x)))).map((b) => b.name);
    if (names.length) out[a.id] = names;
  }
  return out;
}

const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/* brand_usage rows -> the last 30 UTC days, newest first, one column per kind that occurs. */
export function usageTable(rows, nowMs) {
  const days = Array.from({ length: USAGE_DAYS }, (_, i) => ({ day: isoDay(nowMs - i * 86_400_000), total: 0, byKind: {} }));
  const byDay = new Map(days.map((d) => [d.day, d])), totals = {};
  let total = 0;
  for (const r of rows) {
    const d = byDay.get(r.day), n = Number(r.count) || 0;
    if (!d || !n) continue;
    d.byKind[r.kind] = (d.byKind[r.kind] || 0) + n;
    d.total += n; total += n;
    totals[r.kind] = (totals[r.kind] || 0) + n;
  }
  return { days, kinds: Object.keys(totals).sort((a, b) => totals[b] - totals[a] || a.localeCompare(b)), totals, total };
}

const isMissing = (e) => e?.code === "42P01" || e?.code === "PGRST205";
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function mountBrandRoutes(app, { guards, db, fetchAllRows, now = Date.now }) {
  const wrap = (label, fn) => async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!db) return res.status(503).json({ ok: false, error: "storage_unconfigured" });
    if (req.params.id !== undefined && !UUID.test(req.params.id)) return res.status(404).json({ ok: false, error: "not_found" });
    try { await fn(req, res); } catch (e) {
      if (isMissing(e)) return res.status(503).json({ ok: false, error: "missing_table" });
      console.error(`[admin/brands] ${label} failed:`, e?.message);
      res.status(500).json({ ok: false, error: "server_error" });
    }
  };
  const bad = (res, r) => res.status(400).json({ ok: false, error: r.error, detail: r.detail });
  async function update(req, res, fields, note) {
    const { data, error } = await db.from("brands").update(fields).eq("id", req.params.id).select(COLUMNS).maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ ok: false, error: "not_found" });
    console.log(`[admin/brands] "${data.name}": ${note} (by ${req.adminEmail || "unknown"})`);
    res.json({ ok: true, brand: data });
  }

  app.get("/api/admin/brands", ...guards, wrap("list", async (_req, res) => {
    let brands, month;
    try {
      brands = await fetchAllRows(() => db.from("brands").select(COLUMNS).order("created_at", { ascending: false }).order("id"));
      month = await fetchAllRows(() => db.from("brand_usage").select("brand_id,day,kind,count")
        .gte("day", isoDay(now()).slice(0, 8) + "01").order("brand_id").order("day").order("kind"));
    } catch (e) {
      if (isMissing(e)) return res.json({ ok: true, missingTable: true, brands: [] });
      throw e;
    }
    const used = {};
    for (const r of month) used[r.brand_id] = (used[r.brand_id] || 0) + (Number(r.count) || 0);
    const overlaps = domainOverlaps(brands);
    res.json({ ok: true, missingTable: false,
      brands: brands.map((b) => ({ ...b, month_total: used[b.id] || 0, shares_domain_with: overlaps[b.id] || [] })) });
  }));

  app.post("/api/admin/brands", ...guards, wrap("create", async (req, res) => {
    const r = brandFields(req.body, { creating: true });
    if (r.error) return bad(res, r);
    const { data, error } = await db.from("brands").insert({ ...r.fields, public_key: newPublicKey() }).select(COLUMNS).single();
    if (error) throw error;
    console.log(`[admin/brands] "${data.name}" created (by ${req.adminEmail || "unknown"})`);
    res.status(201).json({ ok: true, brand: data });
  }));

  app.patch("/api/admin/brands/:id", ...guards, wrap("update", async (req, res) => {
    const r = brandFields(req.body);
    if (r.error) return bad(res, r);
    await update(req, res, r.fields, "changed " + Object.keys(r.fields).join(", "));
  }));

  app.post("/api/admin/brands/:id/rotate-key", ...guards, wrap("rotate", (req, res) =>
    update(req, res, { public_key: newPublicKey() }, "key rotated")));

  app.get("/api/admin/brands/:id/usage", ...guards, wrap("usage", async (req, res) => {
    const rows = await fetchAllRows(() => db.from("brand_usage").select("day,kind,count").eq("brand_id", req.params.id)
      .gte("day", isoDay(now() - (USAGE_DAYS - 1) * 86_400_000)).order("day").order("kind"));
    res.json({ ok: true, ...usageTable(rows, now()) });
  }));
}
