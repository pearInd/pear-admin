/* =============================================================================
   Tasks, and the personal home page
   -----------------------------------------------------------------------------
   A task has a topic, a status, a due day and one assignee out of ADMIN_EMAILS.
   people  the admins and what they are called: the name they chose, else one made
           from the address. The screen treats two addresses with one name as one person.
   home    everything the home page shows. Each part fails alone: a table that is not
           there yet must not take the next meeting off the page.
   ============================================================================= */
import { InputError, allRows, makeHandler, rowsOf } from "./admin-handler.js";
import { toLocal } from "./meetings.js";
import { buildInsights } from "./insights.js";
import { LIMIT_KINDS } from "./brands.js";

export const STATUSES = ["todo", "doing", "waiting", "stuck", "done", "cancelled"];
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAX_TASKS = 3000, MAX_ROWS = 100_000;
const NAMES = { yair: "יאיר", itai: "איתי" };
const line = (v) => String(v ?? "").replace(/\s+/g, " ").trim();

export const defaultName = (email) => { const id = email.split("@")[0]; return NAMES[id.toLowerCase()] || id; };

const realDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(d + "T00:00:00Z").toJSON()?.slice(0, 10) === d;

/** Only the fields that were sent, checked. A new task must have a title. */
export function cleanTask(b, admins, isNew) {
  const out = {};
  if (isNew || b.title !== undefined) {
    out.title = line(b.title);
    if (!out.title) throw new InputError("צריך לכתוב מה המשימה.");
    if (out.title.length > 200) throw new InputError("שם המשימה ארוך מדי (עד 200 תווים). אפשר להוסיף פרטים בשדה הפירוט.");
  }
  if (b.details !== undefined) {
    const v = String(b.details ?? "").replace(/\r\n/g, "\n").trim();
    if (v.length > 5000) throw new InputError("הפירוט ארוך מדי (עד 5,000 תווים).");
    out.details = v || null;
  }
  if (b.topic !== undefined) out.topic = line(b.topic).slice(0, 40).trim() || "כללי";
  if (b.status !== undefined) {
    if (!STATUSES.includes(b.status)) throw new InputError("מצב לא מוכר.");
    out.status = b.status;
  }
  if (b.assignee !== undefined) {
    out.assignee = line(b.assignee).toLowerCase() || null;
    if (out.assignee && !admins.includes(out.assignee)) throw new InputError("אפשר לשייך רק למי שיש לו גישת מנהל.");
  }
  if (b.due_on !== undefined) {
    out.due_on = line(b.due_on) || null;
    if (out.due_on && !realDay(out.due_on)) throw new InputError("התאריך אינו תקין.");
  }
  if (b.urgent !== undefined) out.urgent = b.urgent === true;
  return out;
}

export function createTaskHandlers({ getClient, adminEmails, now = Date.now, log = console }) {
  const handler = makeHandler("admin/tasks", log, "supabase_setup_v21.sql");
  const table = () => getClient().from("tasks");
  const iso = (t = now()) => new Date(t).toISOString();
  const admins = [...new Set(adminEmails.map((e) => e.toLowerCase()))];
  const idOf = (req) => { if (!UUID.test(req.params.id || "")) throw new InputError("מזהה משימה לא תקין."); return req.params.id; };

  async function people() {
    const rows = rowsOf(await getClient().from("admin_people").select("email,name"));
    const chosen = new Map(rows.map((r) => [r.email, r.name]));
    return admins.map((email) => ({ email, name: chosen.get(email) || defaultName(email) }));
  }
  const allTasks = () => allRows(() => table().select("*").order("created_at", { ascending: false }).order("id"), MAX_TASKS);

  async function count(name, column) {
    const { count: n, error } = await getClient().from(name).select("*", { count: "exact", head: true }).not(column, "is", null);
    if (error) throw new Error(error.message || `count of ${name} failed`);
    return n ?? 0;
  }
  async function nextMeeting() {
    /* The longest meeting is four hours, so one that began earlier than that is over. */
    const rows = rowsOf(await getClient().from("meetings")
      .select("id,brand_name,contact_name,starts_at,duration_min,status,meeting_type,purpose,meet_link")
      .neq("status", "cancelled").gte("starts_at", iso(now() - 4 * 3_600_000)).order("starts_at").limit(20));
    const m = rows.find((r) => Date.parse(r.starts_at) + r.duration_min * 60_000 > now());
    return m ? { ...m, ...toLocal(Date.parse(m.starts_at)) } : null;
  }

  return {
    list: handler(async (req, res) => {
      const [who, tasks] = await Promise.all([people(), allTasks()]);
      res.json({ ok: true, me: req.adminEmail.toLowerCase(), people: who, tasks });
    }),

    save: handler(async (req, res) => {
      const isNew = !req.params.id, row = cleanTask(req.body || {}, admins, isNew);
      if (row.status) row.done_at = row.status === "done" ? iso() : null;
      if (isNew) {
        const [task] = rowsOf(await table().insert({ ...row, created_by: req.adminEmail.toLowerCase() }).select("*"));
        return res.status(201).json({ ok: true, task });
      }
      if (!Object.keys(row).length) throw new InputError("אין מה לשמור.");
      const [task] = rowsOf(await table().update({ ...row, updated_at: iso() }).eq("id", idOf(req)).select("*"));
      if (!task) throw new InputError("המשימה לא נמצאה. אולי היא נמחקה.", 404);
      res.json({ ok: true, task });
    }),

    remove: handler(async (req, res) => {
      const [task] = rowsOf(await table().delete().eq("id", idOf(req)).select("id"));
      if (!task) throw new InputError("המשימה לא נמצאה. אולי היא נמחקה.", 404);
      res.json({ ok: true });
    }),

    /* The caller's own name only: the address comes from the verified token. */
    rename: handler(async (req, res) => {
      const name = line(req.body?.name);
      if (!name || name.length > 40) throw new InputError("צריך שם של עד 40 תווים.");
      rowsOf(await getClient().from("admin_people").upsert({ email: req.adminEmail.toLowerCase(), name, updated_at: iso() }).select("email"));
      res.json({ ok: true, name });
    }),

    home: handler(async (req, res) => {
      const me = req.adminEmail.toLowerCase();
      const part = (name, run, missing) => run().then((value) => ({ value }), (err) => {
        if (!err.missingTable) log.error(`[admin/home] ${name}:`, err?.message);
        return { error: err.missingTable ? missing : "החלק הזה לא נטען. אפשר לנסות שוב ברענון." };
      });
      const [tasks, meeting, stats] = await Promise.all([
        part("tasks", async () => { const [who, tasks] = await Promise.all([people(), allTasks()]); return { people: who, tasks }; },
          "עמדת המשימות תיפתח אחרי הרצת supabase_setup_v21.sql ב-Supabase."),
        part("meeting", nextMeeting, "הפגישות יופיעו אחרי הרצת supabase_setup_v20.sql ב-Supabase."),
        part("stats", async () => {
          const [replies, accepted] = await Promise.all([count("outreach_contacts", "replied_at"), count("outreach_contacts", "accepted_at")]);
          return { replies, accepted };
        }),
      ]);
      res.json({ ok: true, me, name: tasks.value?.people.find((p) => p.email === me)?.name || defaultName(me), tasks, meeting, stats });
    }),

    /* Asked for apart from the page itself, so reading every measurement never holds up the
       tasks. The cart, and the keys, may be missing (null) without losing the rest. */
    insights: handler(async (_req, res) => {
      const from = (name, columns, order, filter = (q) => q) => allRows(() => order.reduce((q, c) => q.order(c), filter(getClient().from(name).select(columns))), MAX_ROWS);
      /* Without supabase_setup_v10.sql there is no gender column: everyone is then "not stated". */
      const gendered = (name, columns, order) => from(name, columns + ",gender", order).catch((err) => { if (!/gender/.test(err?.message || "")) throw err; return from(name, columns, order); });
      const extra = (name, p) => p.catch((err) => { if (!err.missingTable) log.error(`[admin/home/insights] ${name}:`, err?.message); return null; });
      const [sessions, users, carts, brands, usage] = await Promise.all([
        gendered("sessions", "user_id,created_at,size,garment_name", ["created_at", "id"]),
        gendered("users", "id", ["id"]),
        extra("carts", from("room_events", "created_at", ["created_at", "id"], (q) => q.eq("event_type", "cart_add"))),
        extra("brands", from("brands", "id,name", ["id"])),
        extra("usage", from("brand_usage", "brand_id,day,count", ["brand_id", "day", "kind"], (q) => q.in("kind", LIMIT_KINDS))),
      ]);
      res.json({ ok: true, ...buildInsights({ sessions, users, carts, brands, usage }, now()) });
    }),
  };
}
