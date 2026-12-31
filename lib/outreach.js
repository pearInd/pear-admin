/* =============================================================================
   Outreach: contacts and metrics (super-admin screen "אאוטריץ'")
   -----------------------------------------------------------------------------
   Nothing here is typed in by hand. The outreach agents post to
   POST /api/admin/outreach/ingest (header x-outreach-secret = OUTREACH_INGEST_SECRET):

     { "contacts": [{ "key": "https://linkedin.com/in/dana", "name": "Dana", "company": "FOX",
                      "role": "CMO", "country": "IL", "channel": "linkedin",
                      "request_sent_at": "2026-12-30T09:00:00Z", "status": "...", "notes": "..." }],
       "events":   [{ "contact": "https://linkedin.com/in/dana", "type": "accepted", "at": "..." }],
       "metrics":  [{ "source": "linkedin", "key": "followers", "value": 412, "captured_at": "..." }] }

   Every part is optional. `key` is what identifies a person across updates; without it the
   server builds one from channel + name + company, so those three must then stay the same.
   A missing or null field never erases a stored one. Sending the same thing twice changes
   nothing. A bad item is refused on its own and listed in `rejected`; the rest is saved.
   Tables: supabase_setup_v20.sql.

   An agent that cannot hold a secret writes the same body to the Vercel Global Config (Edge
   Config) item `outreach_inbox` instead. The cron and the outreach screen read it, so the same
   content is read many times: there every event needs `at` and every metric `captured_at`, or
   one `updated_at` for the whole item. Without a time, each read would record a new one.
   A new batch may replace the old one once the hourly cron has read it.
   ============================================================================= */
import crypto from "node:crypto";
import { InputError, allRows, makeHandler, rowsOf } from "./admin-handler.js";

export const TZ = "Asia/Jerusalem";
export const CHART_DAYS = 30;
/* Product Hunt's day starts at 00:01 Pacific. */
export const PH_LAUNCH_AT = "2027-01-03T08:01:00Z";
const PH_FRESH_MS = 5 * 60_000;
const PH_URL = "https://api.producthunt.com/v2/api/graphql";
const MAX_ITEMS = 1000, MAX_CONTACTS = 20000, CONTACTS_SENT = 2000;

export const EVENT_FIELDS = {
  request_sent: "request_sent_at", accepted: "accepted_at", pitch_sent: "pitch_sent_at",
  followup: "followup_at", replied: "replied_at", email_sent: "pitch_sent_at",
};
const TIME_FIELDS = ["request_sent_at", "accepted_at", "pitch_sent_at", "followup_at", "replied_at"];
const TEXT_FIELDS = { name: 160, company: 160, role: 160, country: 80, channel: 40, status: 40, notes: 4000 };

const text = (v, max) => {
  if (v === null || v === undefined || typeof v === "object") return null;
  return String(v).trim().slice(0, max) || null;
};

/** An ISO time, or null when absent. Throws on something that is not a plausible time. */
export function cleanTime(v, nowMs) {
  if (v === null || v === undefined || v === "") return null;
  /* "+02" and "+0200" are ISO offsets that JavaScript alone does not read. */
  const t = typeof v === "number" ? v : Date.parse(String(v).trim().replace(/(\d{2}:\d{2}\S*[+-]\d{2}):?(\d{2})?$/, (_, a, b) => `${a}:${b || "00"}`));
  if (!Number.isFinite(t) || t < Date.parse("2020-01-01") || t > nowMs + 2 * 86_400_000) throw new InputError(`bad time: ${String(v).slice(0, 40)}`);
  return new Date(t).toISOString();
}

export function contactKey(c) {
  const given = text(c.key ?? c.contact_key, 301);
  if (given) {
    if (given.length > 300) throw new InputError("key is longer than 300 characters");
    /* One LinkedIn profile arrives as http/https, with www, a slash or tracking parameters. */
    const m = /^(?:https?:\/\/)?(?:[a-z]{2,3}\.)?linkedin\.com\/in\/([^/?#\s]+)/i.exec(given);
    return m ? `linkedin.com/in/${m[1].toLowerCase()}` : given.toLowerCase();
  }
  const name = text(c.name, 160);
  if (!name) throw new InputError("a contact needs a key or a name");
  return [text(c.channel, 40), name, text(c.company, 160)].map((x) => (x || "").toLowerCase().replace(/\s+/g, " ")).join("|").slice(0, 300);
}

export function cleanContact(c, nowMs) {
  if (!c || typeof c !== "object" || Array.isArray(c)) throw new InputError("a contact must be an object");
  const row = { contact_key: contactKey(c) };
  for (const [k, max] of Object.entries(TEXT_FIELDS)) { const v = text(c[k], max); if (v) row[k] = v; }
  if (row.channel) row.channel = row.channel.toLowerCase();
  for (const k of TIME_FIELDS) { const v = cleanTime(c[k], nowMs); if (v) row[k] = v; }
  return row;
}

/** An event is a time on its contact. `contact` is the key, or an object like in `contacts`. */
export function eventToContact(e, nowMs) {
  if (!e || typeof e !== "object") throw new InputError("an event must be an object");
  const field = Object.hasOwn(EVENT_FIELDS, e.type) ? EVENT_FIELDS[e.type] : null;
  if (!field) throw new InputError(`unknown event type: ${String(e.type).slice(0, 40)}`);
  const who = e.contact && typeof e.contact === "object" ? e.contact : { key: e.contact ?? e.key };
  const row = cleanContact(who, nowMs);
  row[field] = cleanTime(e.at, nowMs) || new Date(nowMs).toISOString();
  if (e.type === "email_sent") row.channel = "email";
  return row;
}

export function cleanMetric(m, nowMs) {
  const named = text(m?.source, 40)?.toLowerCase(), source = named && /^product[ _-]?hunt$/.test(named) ? "producthunt" : named, key = text(m?.key, 60)?.toLowerCase();
  const value = typeof m?.value === "string" && m.value.trim() ? Number(m.value) : m?.value;
  if (!source || !key) throw new InputError("a metric needs source and key");
  if (typeof value !== "number" || !Number.isFinite(value)) throw new InputError(`metric ${source}/${key}: value must be a number`);
  return { source, key, value, captured_at: cleanTime(m.captured_at, nowMs) || new Date(nowMs).toISOString() };
}

/** The body -> rows, one per contact and one per metric reading, plus what was refused. */
export function parseIngest(body, nowMs) {
  const b = body && typeof body === "object" ? body : {};
  const list = (k) => {
    if (b[k] === undefined || b[k] === null) return [];
    if (!Array.isArray(b[k])) throw new InputError(`${k} must be a list`);
    if (b[k].length > MAX_ITEMS) throw new InputError(`${k}: at most ${MAX_ITEMS} per call`);
    return b[k];
  };
  const contacts = new Map(), metrics = new Map(), rejected = [];
  const each = (kind, fn) => list(kind).forEach((item, index) => {
    try { fn(item); }
    catch (err) { if (!(err instanceof InputError)) throw err; rejected.push({ in: kind, index, reason: err.message }); }
  });
  const put = (row) => contacts.set(row.contact_key, { ...contacts.get(row.contact_key), ...row });
  each("contacts", (c) => put(cleanContact(c, nowMs)));
  each("events", (e) => put(eventToContact(e, nowMs)));
  each("metrics", (m) => { const r = cleanMetric(m, nowMs); metrics.set([r.source, r.key, r.captured_at].join("|"), r); });
  return { contacts: [...contacts.values()], metrics: [...metrics.values()], rejected };
}

/** The inbox is read again and again, so its items take their time from the content, never from the clock. */
export function parseInbox(item, nowMs) {
  if (!item || typeof item !== "object" || Array.isArray(item)) throw new InputError("outreach_inbox must be an object");
  const at = cleanTime(item.updated_at, nowMs), untimed = [];
  const timed = (kind, field) => !Array.isArray(item[kind]) ? item[kind] : item[kind].map((x, index) => {
    if (!x || typeof x !== "object" || x[field]) return x;
    if (at) return { ...x, [field]: at };
    untimed.push({ in: kind, index, reason: `needs ${field}, or updated_at on the whole item` });
    return undefined;
  });
  const parsed = parseIngest({ contacts: item.contacts, events: timed("events", "at"), metrics: timed("metrics", "captured_at") }, nowMs);
  const seen = new Set(untimed.map((x) => x.in + x.index));
  return { ...parsed, rejected: [...untimed, ...parsed.rejected.filter((x) => !seen.has(x.in + x.index))] };
}

/** One item of the store behind a connection string, https://global-config.vercel.com/ecfg_x?token=y. */
export async function readInbox(connection, fetchImpl = fetch) {
  const url = new URL(connection), token = url.searchParams.get("token");
  if (url.protocol !== "https:" || !["global-config.vercel.com", "edge-config.vercel.com"].includes(url.hostname) || !token) throw new Error("not a Global Config connection string");
  const res = await fetchImpl(`${url.origin}${url.pathname}/item/outreach_inbox`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8_000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Global Config answered ${res.status}`);
  return res.json();
}

export function secretMatches(given, expected) {
  const h = (v) => crypto.createHash("sha256").update(String(v ?? "")).digest();
  return !!expected && crypto.timingSafeEqual(h(given), h(expected));
}

/* The agents' last word wins only where it says something the times cannot. */
const FINAL = new Set(["meeting", "won", "lost", "not_interested", "not_fit", "bounced"]);
export function stageOf(c) {
  const s = String(c.status || "").toLowerCase();
  if (FINAL.has(s)) return s;
  if (c.replied_at) return "replied";
  if (c.followup_at) return "followup";
  if (c.pitch_sent_at) return "pitched";
  if (c.accepted_at) return "accepted";
  if (c.request_sent_at) return "requested";
  return s || "new";
}

const dayFormat = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
export const localDay = (t) => dayFormat.format(new Date(t));

export function summarize(contacts, nowMs, days = CHART_DAYS) {
  const n = (f) => contacts.filter(f).length;
  const requested = n((c) => c.request_sent_at), acceptedOfRequested = n((c) => c.request_sent_at && c.accepted_at);
  const pitches = n((c) => c.pitch_sent_at), repliedOfPitched = n((c) => c.pitch_sent_at && c.replied_at);
  const daily = [], byDay = new Map();
  /* Noon-anchored steps: a clock change can neither skip nor repeat a calendar day. */
  const noon = Date.parse(localDay(nowMs) + "T12:00:00Z");
  for (let i = days - 1; i >= 0; i--) {
    const row = { day: new Date(noon - i * 86_400_000).toISOString().slice(0, 10), requests: 0, accepted: 0, pitches: 0, replies: 0 };
    daily.push(row); byDay.set(row.day, row);
  }
  const count = (at, k) => { const row = at && byDay.get(localDay(at)); if (row) row[k] += 1; };
  for (const c of contacts) {
    count(c.request_sent_at, "requests"); count(c.accepted_at, "accepted");
    count(c.pitch_sent_at, "pitches"); count(c.replied_at, "replies");
  }
  return {
    contacts: contacts.length, requests: requested, accepted: n((c) => c.accepted_at),
    accept_rate: requested ? Math.round((acceptedOfRequested / requested) * 100) : null,
    pitches, replies: n((c) => c.replied_at),
    reply_rate: pitches ? Math.round((repliedOfPitched / pitches) * 100) : null,
    emails: n((c) => c.channel === "email" && (c.pitch_sent_at || c.request_sent_at || c.followup_at)),
    daily,
  };
}

/** Newest first in; the latest reading of each source/key out, with the one before the last day for the change. */
export function latestMetrics(rows) {
  const out = new Map();
  for (const r of rows) {
    const id = r.source + "|" + r.key, at = Date.parse(r.captured_at), have = out.get(id);
    if (!have) out.set(id, { source: r.source, key: r.key, value: Number(r.value), captured_at: r.captured_at, day_ago: null });
    else if (have.day_ago === null && Date.parse(have.captured_at) - at >= 86_400_000) have.day_ago = Number(r.value);
  }
  return [...out.values()].sort((a, b) => a.source.localeCompare(b.source) || a.key.localeCompare(b.key));
}

/** votes, comments, rank of the launch, or null when Product Hunt has no public post at the slug. */
export async function fetchProductHunt({ token, slug, fetchImpl = fetch }) {
  const ask = async (rank) => {
    const res = await fetchImpl(PH_URL, {
      method: "POST", signal: AbortSignal.timeout(10_000),
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query: `query($slug: String!) { post(slug: $slug) { votesCount commentsCount ${rank ? "dailyRank" : ""} } }`, variables: { slug } }),
    });
    const data = await res.json().catch(() => null);
    return { status: res.status, data };
  };
  let { status, data } = await ask(true);
  /* dailyRank is not in Product Hunt's published schema file; votes must survive its removal. */
  if (data?.errors && /dailyRank/.test(JSON.stringify(data.errors))) ({ status, data } = await ask(false));
  if (status !== 200 || data?.errors || !data?.data) throw new Error(`Product Hunt answered ${status}`);
  const p = data.data.post;
  return p ? { votes: Number(p.votesCount) || 0, comments: Number(p.commentsCount) || 0, rank: Number(p.dailyRank) || null } : null;
}

export function createOutreachHandlers({ getClient, env = process.env, now = Date.now, log = console, fetchImpl = fetch }) {
  const handler = makeHandler("admin/outreach", log);
  const phConfigured = () => Boolean(env.PRODUCT_HUNT_TOKEN && env.PRODUCT_HUNT_SLUG);
  let inboxSeen = null;                                // the content this instance stored last
  let phNotFoundAt = 0;                                // no row is stored for "no post yet", so remember it here

  async function store({ contacts, metrics }) {
    const db = getClient();
    if (contacts.length) rowsOf(await db.rpc("outreach_upsert_contacts", { p_rows: contacts }));
    if (metrics.length) rowsOf(await db.from("outreach_metrics").upsert(metrics, { onConflict: "source,key,captured_at" }));
  }

  async function pullInbox() {
    const connection = env.GLOBAL_CONFIG || env.EDGE_CONFIG;
    if (!connection) return { state: "unconfigured", rejected: [] };
    let item, parsed;
    try {
      item = await readInbox(connection, fetchImpl);
      parsed = item ? parseInbox(item, now()) : { contacts: [], metrics: [], rejected: [] };
    } catch (err) {
      log.error("[admin/outreach] inbox:", err?.message);
      return { state: "error", rejected: err instanceof InputError ? [{ in: "outreach_inbox", reason: err.message }] : [] };
    }
    const hash = crypto.createHash("sha256").update(JSON.stringify(item)).digest("hex"), { rejected } = parsed;
    if (hash === inboxSeen || !(parsed.contacts.length + parsed.metrics.length)) return { state: "fresh", rejected };
    await store(parsed);
    inboxSeen = hash;
    log.log(`[admin/outreach] inbox: ${parsed.contacts.length} contacts, ${parsed.metrics.length} metrics, ${rejected.length} rejected`);
    return { state: "updated", contacts: parsed.contacts.length, metrics: parsed.metrics.length, rejected };
  }

  /** Reads Product Hunt unless a reading under five minutes old exists. */
  async function pollProductHunt() {
    if (!phConfigured()) return { state: "unconfigured" };
    const db = getClient();
    const [last] = rowsOf(await db.from("outreach_metrics").select("captured_at").eq("source", "producthunt").eq("key", "votes")
      .order("captured_at", { ascending: false }).limit(1)) || [];
    if (last && now() - Date.parse(last.captured_at) < PH_FRESH_MS) return { state: "fresh" };
    if (now() - phNotFoundAt < PH_FRESH_MS) return { state: "not_found" };
    let post;
    try { post = await fetchProductHunt({ token: env.PRODUCT_HUNT_TOKEN, slug: env.PRODUCT_HUNT_SLUG, fetchImpl }); }
    catch (err) { log.error("[admin/outreach] product hunt:", err?.message); return { state: "error" }; }
    if (!post) { phNotFoundAt = now(); return { state: "not_found" }; }
    const captured_at = new Date(now()).toISOString();
    rowsOf(await db.from("outreach_metrics").insert(["votes", "comments", "rank"].filter((k) => post[k] !== null)
      .map((key) => ({ source: "producthunt", key, value: post[key], captured_at }))));
    return { state: "updated" };
  }

  return {
    /* No admin session here: the caller is an agent, and the shared secret is the whole gate. */
    ingestAuth(req, res, next) {
      if (!env.OUTREACH_INGEST_SECRET) return res.status(503).json({ ok: false, error: "unconfigured", message: "OUTREACH_INGEST_SECRET is not set." });
      if (!secretMatches(req.headers["x-outreach-secret"], env.OUTREACH_INGEST_SECRET)) return res.status(401).json({ ok: false, error: "unauthorized" });
      next();
    },

    ingest: handler(async (req, res) => {
      const { contacts, metrics, rejected } = parseIngest(req.body, now());
      await store({ contacts, metrics });
      log.log(`[admin/outreach] ingest: ${contacts.length} contacts, ${metrics.length} metrics, ${rejected.length} rejected`);
      res.json({ ok: true, contacts: contacts.length, metrics: metrics.length, rejected });
    }),

    cronAuth(req, res, next) {
      if (!env.CRON_SECRET || !secretMatches(req.headers.authorization, `Bearer ${env.CRON_SECRET}`)) return res.status(401).json({ ok: false, error: "unauthorized" });
      next();
    },
    /* One after the other: the inbox may carry a Product Hunt reading, which makes the poll unnecessary. */
    refresh: handler(async (_req, res) => {
      const inbox = await pullInbox(), product_hunt = await pollProductHunt();
      res.json({ ok: true, updated: [inbox, product_hunt].some((x) => x.state === "updated"), inbox, product_hunt });
    }),

    list: handler(async (_req, res) => {
      const db = getClient();
      const [contacts, other, ph] = await Promise.all([
        allRows(() => db.from("outreach_contacts").select("*").order("updated_at", { ascending: false }).order("id"), MAX_CONTACTS),
        allRows(() => db.from("outreach_metrics").select("*").neq("source", "producthunt").order("captured_at", { ascending: false }).order("source").order("key"), 3000),
        allRows(() => db.from("outreach_metrics").select("*").eq("source", "producthunt").order("captured_at", { ascending: false }).order("key"), 1000),
      ]);
      const summary = summarize(contacts, now()), metrics = latestMetrics([...other, ...ph]);
      /* An agent that counts its emails itself knows better than the contact rows. */
      const sent = metrics.find((m) => m.source === "email" && m.key === "sent");
      if (sent) summary.emails = sent.value;
      res.json({
        ok: true, summary, metrics: metrics.filter((m) => m !== sent),
        product_hunt: { configured: phConfigured(), slug: env.PRODUCT_HUNT_SLUG || null, launch_at: PH_LAUNCH_AT,
          votes: ph.filter((m) => m.key === "votes").slice(0, 60).map((m) => Number(m.value)).reverse() },
        contacts: contacts.slice(0, CONTACTS_SENT).map(({ id, name, company, role, country, channel, contact_key, status, notes, ...c }) => ({
          id, name: name || contact_key, company, role, country, channel, notes,
          stage: stageOf({ status, ...c }), request_sent_at: c.request_sent_at, accepted_at: c.accepted_at,
          pitch_sent_at: c.pitch_sent_at, followup_at: c.followup_at, replied_at: c.replied_at,
        })),
      });
    }),
  };
}
