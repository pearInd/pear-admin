/* =============================================================================
   iPhone widgets, drawn by the free Scriptable app (pear-widget-ios.js)
   -----------------------------------------------------------------------------
   connect   a signed-in teammate, after a passkey check, gets a short script to paste. It holds a
             one-time code, good for 30 minutes and one phone, never the access itself.
   pair      the phone trades the code for its own token. Only hashes are stored.
   auth      every request asks again whether the person may still enter, so removing or suspending
             them, or disconnecting the phone in the personal page, closes the widget at once.
   data      titles, times and counts of that person's own rooms. No details, notes, contacts or keys.
   open      a tap leaves the page it was on; the app, which iOS opens without an address, takes it once.
   The token changes nothing but the status of the person's own open tasks.
   ============================================================================= */
import crypto from "node:crypto";
import { InputError, makeHandler, rowsOf } from "./admin-handler.js";
import { toLocal } from "./meetings.js";
import { mayOpen } from "./people.js";

const CODE_MS = 30 * 60_000, SEEN_MS = 10 * 60_000, OPEN_MS = 2 * 60_000, MAX_PHONES = 5, DAY = 86_400_000;
const WEIGHT = { stuck: 0, doing: 1, todo: 2, waiting: 3 };
const secret = () => crypto.randomBytes(32).toString("base64url");
const hash = (v) => crypto.createHash("sha256").update(String(v)).digest("hex");

/** What is pasted into Scriptable. The widget itself is downloaded, so it updates without a second paste. */
export const loader = (base, code) => `// PEAR Admin
const BASE = ${JSON.stringify(base)}, CODE = ${JSON.stringify(code)};
const fm = FileManager.local(), file = fm.joinPath(fm.documentsDirectory(), "pear-widget-code.js");
if (!fm.fileExists(file)) {
  const r = new Request(BASE + "/pear-widget-ios.js"), text = await r.loadString();
  if (r.response.statusCode !== 200 || !text.startsWith("/* PEAR widget")) throw new Error("PEAR: download failed");
  fm.writeString(file, text);
}
const Run = Object.getPrototypeOf(async function () {}).constructor;
await new Run("BASE", "CODE", "FILE", fm.readString(file))(BASE, CODE, file);
Script.complete();
`;

/** Late and urgent first, then what is in work, then by day. */
export function sortTasks(tasks, today) {
  const rank = (t) => [t.due_on && t.due_on < today ? 0 : 1, t.urgent ? 0 : 1, t.due_on === today ? 0 : 1, WEIGHT[t.status], t.due_on || "9999"];
  return tasks.map((t) => [rank(t), t]).sort(([a], [b]) => { const i = a.findIndex((v, n) => v !== b[n]); return i < 0 ? 0 : a[i] < b[i] ? -1 : 1; }).map(([, t]) => t);
}

export function createWidget({ getClient, owners, find, myTasks, code: codeVersion, env = process.env.VERCEL_ENV || "local", now = Date.now, log = console }) {
  const handler = makeHandler("admin/widget", log, "supabase_setup_v25.sql");
  const table = () => getClient().from("admin_widgets");
  const iso = (t = now()) => new Date(t).toISOString();
  const owner = new Set(owners.map((e) => e.toLowerCase()));
  const me = (req) => req.adminEmail.toLowerCase();
  const LOST = "החיבור של הווידג'ט נותק. אפשר לחבר מחדש ב\"העמוד שלי\" באדמין.";

  async function phones(email) {
    return rowsOf(await table().select("id,device,created_at,last_seen_at,token_hash").eq("email", email).eq("env", env).order("created_at"))
      .filter((p) => p.token_hash).map(({ token_hash, ...p }) => p);
  }
  async function meetings() {
    const rows = rowsOf(await getClient().from("meetings").select("id,brand_name,starts_at,duration_min,meeting_type")
      .neq("status", "cancelled").gte("starts_at", iso(now() - 4 * 3_600_000)).order("starts_at").limit(12));
    return rows.filter((m) => Date.parse(m.starts_at) + m.duration_min * 60_000 > now()).slice(0, 6)
      .map((m) => ({ id: m.id, brand: m.brand_name, type: m.meeting_type || null, min: m.duration_min, at: Date.parse(m.starts_at), ...toLocal(Date.parse(m.starts_at)) }));
  }
  async function tried() {
    const midnight = (() => { const [h, m] = toLocal(now()).time.split(":").map(Number); return now() - (h * 60 + m) * 60_000; })();
    const since = async (t) => { const { count, error } = await getClient().from("sessions").select("id", { count: "exact", head: true }).gte("created_at", iso(t)); if (error) throw new Error(error.message); return count || 0; };
    const [today, week] = await Promise.all([since(midnight), since(midnight - 6 * DAY)]);
    return { today, week };
  }

  return {
    show: handler(async (req, res) => res.json({ ok: true, phones: await phones(me(req)), preview: env === "preview" })),

    connect: handler(async (req, res) => {
      const email = me(req), code = secret();
      if ((await phones(email)).length >= MAX_PHONES) throw new InputError(`אפשר לחבר עד ${MAX_PHONES} מכשירים. צריך לנתק אחד קודם.`);
      rowsOf(await table().delete().eq("email", email).eq("env", env).is("token_hash", null).select("id"));
      rowsOf(await table().insert({ email, env, code_hash: hash(code), code_until: iso(now() + CODE_MS), created_at: iso() }).select("id"));
      res.json({ ok: true, script: loader(`${/^(localhost|127\.)/.test(req.get("host")) ? "http" : "https"}://${req.get("host")}`, code) });
    }),

    disconnect: handler(async (req, res) => {
      const id = String(req.body?.id || "");
      if (!/^[0-9a-f-]{36}$/i.test(id)) throw new InputError("המכשיר לא נמצא.", 404);
      rowsOf(await table().delete().eq("id", id).eq("email", me(req)).eq("env", env).select("id"));
      res.json({ ok: true, phones: await phones(me(req)) });
    }),
    /* A lost phone, cleared by another owner: its widgets go with its passkeys. */
    async forget(email) { try { rowsOf(await table().delete().eq("email", email.toLowerCase()).select("id")); } catch (err) { if (!err.missingTable) throw err; } },

    /* One statement, so a code can never open two phones. */
    pair: handler(async (req, res) => {
      const token = secret(), device = String(req.body?.device ?? "").replace(/\s+/g, " ").trim().slice(0, 60) || "iPhone";
      const [row] = rowsOf(await table().update({ token_hash: hash(token), code_hash: null, code_until: null, device, last_seen_at: iso() })
        .eq("code_hash", hash(req.body?.code)).eq("env", env).is("token_hash", null).gte("code_until", iso()).select("id"));
      if (!row) throw new InputError("הקוד כבר שימש או שפג תוקפו. אפשר להעתיק קוד חדש מ\"העמוד שלי\" באדמין.", 401);
      res.json({ ok: true, token });
    }),

    auth: handler(async (req, res) => {
      const token = /^Bearer ([\w-]{43})$/.exec(req.get("authorization") || "")?.[1];
      const [row] = token ? rowsOf(await table().select("id,email,last_seen_at").eq("token_hash", hash(token)).eq("env", env)) : [];
      if (!row) throw new InputError(LOST, 401);
      const person = owner.has(row.email) ? null : await find(row.email);
      if (!owner.has(row.email) && !(person?.active && person.kind === "team")) throw new InputError(LOST, 401);
      req.adminEmail = row.email; req.person = person || undefined;
      if (!row.last_seen_at || now() - Date.parse(row.last_seen_at) > SEEN_MS) await table().update({ last_seen_at: iso() }).eq("id", row.id);
      req.widget = row.id;
    }),

    open: handler(async (req, res) => {
      const room = String(req.body?.room || "");
      if (!/^[a-z]{1,20}$/.test(room)) throw new InputError("העמוד לא נמצא.");
      rowsOf(await table().update({ open_room: room, open_at: iso() }).eq("id", req.widget).select("id"));
      res.json({ ok: true });
    }),
    opened: handler(async (req, res) => {
      let room = null;
      try {
        const [row] = rowsOf(await table().select("id,open_room").eq("email", me(req)).eq("env", env).gte("open_at", iso(now() - OPEN_MS)).order("open_at", { ascending: false }).limit(1));
        room = row?.open_room || null;
        if (row) rowsOf(await table().update({ open_room: null, open_at: null }).eq("email", me(req)).eq("env", env).select("id"));
      } catch (err) { if (!err.missingTable) throw err; }          // before v26: the app opens on its own page
      res.json({ ok: true, room });
    }),

    data: handler(async (req, res) => {
      /* null: not this person's room. A part that failed says so and does not take the others with it. */
      const part = (room, run) => mayOpen(req, room) ? run().catch((err) => { log.error(`[admin/widget] ${room}:`, err?.message); return { failed: true }; }) : null;
      const today = toLocal(now()).date;
      const [mine, next, count] = await Promise.all([part("tasks", () => myTasks(req)), part("meetings", meetings), part("analytics", tried)]);
      const open = Array.isArray(mine) ? sortTasks(mine.filter((t) => t.status in WEIGHT), today) : null;
      res.json({ ok: true, code: codeVersion, today, at: now(),
        tasks: open ? { open: open.length, today: open.filter((t) => t.due_on === today).length, late: open.filter((t) => t.due_on && t.due_on < today).length,
          list: open.slice(0, 14).map((t) => ({ id: t.id, title: t.title, status: t.status, urgent: t.urgent === true, due: t.due_on || null })) } : mine,
        meetings: next, tried: count });
    }),

    /* Before the tasks' own save(): only an open task that is this person's, and only its status. */
    onlyStatus: handler(async (req, res) => {
      if (!mayOpen(req, "tasks")) throw new InputError("אין גישה למשימות.", 403);
      if (!(await myTasks(req)).some((t) => t.id === req.params.id && t.status in WEIGHT)) throw new InputError("המשימה כבר לא פתוחה אצלך.", 404);
      const { status, proof } = req.body || {};
      req.body = { status: String(status || ""), ...(status === "done" ? { proof: { body: proof } } : {}) };
    }),
  };
}
/** handler() ends the request itself on an error; otherwise the next one runs. */
export const thenNext = (step) => async (req, res, next) => { await step(req, res); if (!res.headersSent) next(); };
