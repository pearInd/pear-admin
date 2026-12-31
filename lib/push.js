/* =============================================================================
   Notifications to the devices of whoever agreed (web push)
   -----------------------------------------------------------------------------
   by event   a task given to someone, a note, a finished or stuck task, a new meeting
   by clock   the hourly cron: a meeting that is close, and three short updates a day
   Whether a person may still know about something is asked again at every sending, so removing or
   suspending them silences their phone at once. A failed notification never fails the action.
   ============================================================================= */
import { generateRequestDetails, generateVAPIDKeys } from "web-push";
import { InputError, allRows, makeHandler, rowsOf } from "./admin-handler.js";
import { toLocal } from "./meetings.js";
import { mayOpen } from "./people.js";
import { defaultName } from "./tasks.js";

export const KINDS = ["tasks", "meetings", "daily"];
const SUBJECT = "https://admin.pear-ai.io", MAX_DEVICES = 10, HOUR = 3600_000;
const SOON_MS = 125 * 60_000;            // the cron comes once in each hour, at any minute of it: up to two hours apart
const OPEN = ["todo", "doing", "waiting", "stuck"];

/* The server posts to this address, so it must be one of the browsers' own push services. */
const SERVICE = /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)+push\.apple\.com|([a-z0-9-]+\.)+notify\.windows\.com)$/;
export function cleanDevice(b) {
  let url; try { url = new URL(b?.endpoint); } catch { url = null; }
  const ok = url && url.protocol === "https:" && !url.port && !url.username && SERVICE.test(url.hostname) && url.href.length <= 1000
    && /^[\w-]{80,100}=*$/.test(b.keys?.p256dh || "") && /^[\w-]{16,40}=*$/.test(b.keys?.auth || "");
  if (!ok) throw new InputError("הדפדפן הזה לא נתן כתובת תקינה להתראות.");
  return { endpoint: url.href, p256dh: b.keys.p256dh, auth: b.keys.auth };
}
const cleanKinds = (v) => Array.isArray(v) ? KINDS.filter((k) => v.includes(k)) : KINDS;
const addDay = (d) => new Date(Date.parse(d + "T12:00:00Z") + 24 * HOUR).toISOString().slice(0, 10);

const tasksN = (n, what) => n === 1 ? `משימה אחת ${what[0]}` : `${n} משימות ${what[1]}`;
const meetingsText = (list) => list.length === 1 ? `פגישה עם ${list[0].brand_name} ב-${list[0].time}` : `${list.length} פגישות, הראשונה עם ${list[0].brand_name} ב-${list[0].time}`;
/** The update for this hour of the day, or null when there is nothing to say. */
export function dailyText(part, { name, today, tasks, meetings, tried }) {
  const open = tasks.filter((t) => OPEN.includes(t.status)), due = open.filter((t) => t.due_on === today).length, late = open.filter((t) => t.due_on && t.due_on < today).length;
  const on = (d) => meetings.filter((m) => m.date === d);
  if (part === "morning") {
    const lines = [on(today).length ? `היום: ${meetingsText(on(today))}.` : "", due ? `${tasksN(due, ["להיום", "להיום"])}.` : "", late ? `${tasksN(late, ["באיחור", "באיחור"])}.` : "",
      !due && !late && open.length ? `${tasksN(open.length, ["פתוחה", "פתוחות"])}.` : ""].filter(Boolean);
    return { title: `בוקר טוב, ${name}`, body: lines.join(" ") || "אין היום פגישות או משימות פתוחות." };
  }
  if (part === "midday") {
    if (!open.length) return null;
    const stuck = open.filter((t) => t.status === "stuck").length, doing = open.filter((t) => t.status === "doing").length;
    return { title: "איך מתקדם?", body: [due ? `נשארו להיום: ${due === 1 ? "משימה אחת" : `${due} משימות`}.` : "", doing ? `${tasksN(doing, ["בעבודה", "בעבודה"])}.` : "", stuck ? `${tasksN(stuck, ["נתקעה", "נתקעו"])}.` : "",
      !due && !doing && !stuck ? `${tasksN(open.length, ["פתוחה", "פתוחות"])} ועוד לא בעבודה.` : ""].filter(Boolean).join(" ") };
  }
  const done = tasks.filter((t) => t.status === "done" && t.done_at && toLocal(Date.parse(t.done_at)).date === today).length, next = on(addDay(today));
  return { title: "סיכום היום", body: [done ? `${tasksN(done, ["הסתיימה", "הסתיימו"])}.` : "", open.length ? `${tasksN(open.length, ["פתוחה", "פתוחות"])}.` : "כל המשימות סגורות.",
    tried ? `${tried === 1 ? "מדידה אחת" : `${tried} מדידות`} היום.` : "", next.length ? `מחר: ${meetingsText(next)}.` : ""].filter(Boolean).join(" ") };
}
/* A window and not one hour, so a cron that was late or skipped does not lose the update. */
export const partOf = (hour) => hour >= 8 && hour < 11 ? "morning" : hour >= 13 && hour < 16 ? "midday" : hour >= 19 && hour < 22 ? "evening" : null;

export function createPush({ getClient, owners, find, env = process.env.VERCEL_ENV || "local", fetchImpl = (...a) => fetch(...a), now = Date.now, log = console }) {
  const handler = makeHandler("admin/push", log, "supabase_setup_v24.sql");
  const devices = () => getClient().from("push_devices");
  const iso = (t = now()) => new Date(t).toISOString();
  const me = (req) => req.adminEmail.toLowerCase();
  const isOwner = (email) => owners.some((o) => o.toLowerCase() === email);

  let pair = null;
  async function keys() {
    if (pair) return pair;
    const read = async () => rowsOf(await getClient().from("push_keys").select("public_key,private_key").eq("id", 1))[0];
    let row = await read();
    if (!row) {
      const k = generateVAPIDKeys();
      rowsOf(await getClient().from("push_keys").upsert({ id: 1, public_key: k.publicKey, private_key: k.privateKey }, { onConflict: "id", ignoreDuplicates: true }).select("id"));
      row = await read();                                    // another instance may have been first: its pair is the one
    }
    return pair = { publicKey: row.public_key, privateKey: row.private_key };
  }

  async function may(email, room) {
    if (isOwner(email)) return true;
    const p = await find(email);
    return Boolean(p?.active) && p.kind === "team" && (!room || mayOpen({ person: p }, room));
  }

  /** true: delivered to the push service. A device that is gone is forgotten. */
  async function post(d, message) {
    const { publicKey, privateKey } = await keys();
    const r = generateRequestDetails({ endpoint: d.endpoint, keys: { p256dh: d.p256dh, auth: d.auth } }, JSON.stringify(message),
      { TTL: 6 * 3600, urgency: "high", contentEncoding: "aes128gcm", vapidDetails: { subject: SUBJECT, publicKey, privateKey } });
    const { "Content-Length": _length, ...headers } = r.headers;
    const res = await fetchImpl(r.endpoint, { method: "POST", headers, body: r.body, redirect: "error", signal: AbortSignal.timeout(4000) });
    if (res.status === 404 || res.status === 410) { await devices().delete().eq("endpoint", d.endpoint); return false; }
    if (!res.ok) log.error("[push] refused:", res.status, new URL(d.endpoint).hostname);
    return res.ok;
  }
  const sendAll = (list, message) => Promise.all(list.map((d) => post(d, message).catch((err) => { log.error("[push]", err?.name, err?.message); return false; })));

  /** Never throws and never holds an action back for long. */
  async function notify(to, kind, room, message) {
    try {
      const emails = [...new Set(to.filter(Boolean).map((e) => e.toLowerCase()))];
      if (!emails.length) return;
      const list = rowsOf(await devices().select("*").in("email", emails).eq("env", env).contains("kinds", [kind]));
      const allowed = new Map(await Promise.all([...new Set(list.map((d) => d.email))].map(async (e) => [e, await may(e, room)])));
      await sendAll(list.filter((d) => allowed.get(d.email)), message);
    } catch (err) { if (!err?.missingTable) log.error("[push]", err?.message); }
  }

  /* ── by the clock ── */
  async function first(key) {
    const { error } = await getClient().from("push_sent").insert({ key, at: iso() });
    if (error && error.code !== "23505") rowsOf({ error });
    return !error;
  }
  async function tick() {
    const list = rowsOf(await devices().select("*").eq("env", env).order("endpoint"));
    if (!list.length) return { sent: 0 };
    const t = now(), local = toLocal(t), part = partOf(+local.time.slice(0, 2)), emails = [...new Set(list.map((d) => d.email))];
    const optional = (p) => p.catch((err) => { if (!err.missingTable) log.error("[push] tick:", err?.message); return []; });
    const [tasks, meetings, named] = await Promise.all([
      optional(allRows(() => getClient().from("tasks").select("id,status,assignees,due_on,done_at").order("id"), 5000)),
      optional((async () => rowsOf(await getClient().from("meetings").select("id,brand_name,starts_at,status").neq("status", "cancelled").gte("starts_at", iso(t - 24 * HOUR)).lt("starts_at", iso(t + 48 * HOUR)).order("starts_at")))()),
      optional((async () => rowsOf(await getClient().from("admin_people").select("email,name")))()),
    ]);
    const all = meetings.map((m) => ({ ...m, at: Date.parse(m.starts_at), ...toLocal(Date.parse(m.starts_at)) }));
    let sent = 0;
    const give = async (email, kind, key, message) => {
      const to = list.filter((d) => d.email === email && d.kinds.includes(kind));
      if (to.length && await first(key)) sent += (await sendAll(to, message)).filter(Boolean).length;
    };
    for (const email of emails) {
      try {
        if (!(await may(email))) continue;
        const [sees, does, reads] = await Promise.all(["meetings", "tasks", "analytics"].map((r) => may(email, r)));
        if (sees) for (const m of all) if (m.at > t && m.at <= t + SOON_MS)
          await give(email, "meetings", `meeting:${m.id}:${m.at}:${email}`, { title: `פגישה עם ${m.brand_name}`, body: `מתחילה ב-${m.time}. ההכנה והפרטים באדמין.`, url: "/#meetings", tag: `meeting-${m.id}` });
        if (!part || !list.some((d) => d.email === email && d.kinds.includes("daily"))) continue;
        let tried = 0;
        if (part === "evening" && reads) {
          const { count, error } = await getClient().from("sessions").select("id", { count: "exact", head: true }).gte("created_at", iso(t - (+local.time.slice(0, 2) * 60 + +local.time.slice(3)) * 60_000));
          if (!error) tried = count || 0;
        }
        const text = dailyText(part, { name: named.find((n) => n.email === email)?.name || defaultName(email), today: local.date, tried,
          tasks: does ? tasks.filter((x) => x.assignees?.includes(email)) : [], meetings: sees ? all.filter((m) => m.at > t) : [] });
        if (text) await give(email, "daily", `${part}:${local.date}:${email}`, { ...text, url: "/#home", tag: "daily" });
      } catch (err) { log.error("[push] tick:", err?.message); }
    }
    await getClient().from("push_sent").delete().lt("at", iso(t - 7 * 24 * HOUR));
    return { sent };
  }

  return {
    notify, tick,
    show: handler(async (_req, res) => res.json({ ok: true, key: (await keys()).publicKey })),
    /* The address of the person comes from the verified token. A device belongs to whoever agreed on it last. */
    save: handler(async (req, res) => {
      const d = cleanDevice(req.body), email = me(req);
      const [was] = rowsOf(await devices().select("email,kinds").eq("endpoint", d.endpoint));
      const kinds = req.body.kinds === undefined && was?.email === email ? was.kinds : cleanKinds(req.body.kinds);
      rowsOf(await devices().upsert({ ...d, email, kinds, env, updated_at: iso() }).select("endpoint"));
      const mine = rowsOf(await devices().select("endpoint").eq("email", email).eq("env", env).order("updated_at", { ascending: false }));
      if (mine.length > MAX_DEVICES) await devices().delete().in("endpoint", mine.slice(MAX_DEVICES).map((x) => x.endpoint));
      res.json({ ok: true, kinds });
    }),
    forget: handler(async (req, res) => {
      rowsOf(await devices().delete().eq("endpoint", String(req.body?.endpoint || "")).eq("email", me(req)).select("endpoint"));
      res.json({ ok: true });
    }),
    test: handler(async (req, res) => {
      const [d] = rowsOf(await devices().select("*").eq("endpoint", String(req.body?.endpoint || "")).eq("email", me(req)));
      if (!d) throw new InputError("ההתראות לא מופעלות במכשיר הזה.", 404);
      const [ok] = await sendAll([d], { title: "PEAR Admin", body: "ההתראות עובדות במכשיר הזה.", url: "/#home", tag: "test" });
      if (!ok) throw new InputError("ההתראה לא נשלחה. אפשר לכבות את ההתראות, להפעיל מחדש ולנסות שוב.", 502);
      res.json({ ok: true });
    }),
  };
}
