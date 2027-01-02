/* =============================================================================
   Tasks, and the personal home page
   -----------------------------------------------------------------------------
   A task has a topic, a status, a due day and any number of assignees: the owners
   (ADMIN_EMAILS) and teammates who were given this room. The owners see every task; a teammate
   only the ones they wrote or were given. Anything else answers as if it did not exist.
   notes   what the admins write to each other on a task, with a screenshot if they like.
   done    needs proof, checked here: a few words or a screenshot of what was done.
   take    makes the caller the one responsible, and opens a finished task again.
   people  the admins and what they are called: the name they chose, else one made
           from the address. The screen treats two addresses with one name as one person.
   home    everything the home page shows. Each part fails alone: a table that is not
           there yet must not take the next meeting off the page.
   ============================================================================= */
import { InputError, allRows, makeHandler, rowsOf } from "./admin-handler.js";
import { toLocal } from "./meetings.js";
import { buildInsights } from "./insights.js";
import { LIMIT_KINDS } from "./brands.js";
import { mayOpen } from "./people.js";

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
  if (b.assignees !== undefined) {
    if (!Array.isArray(b.assignees)) throw new InputError("רשימת האחראים אינה תקינה.");
    out.assignees = [...new Set(b.assignees.map((a) => line(a).toLowerCase()))];
    if (!out.assignees.every((a) => admins.includes(a))) throw new InputError("אפשר לשייך רק למי שיש לו גישת מנהל.");
  }
  if (b.due_on !== undefined) {
    out.due_on = line(b.due_on) || null;
    if (out.due_on && !realDay(out.due_on)) throw new InputError("התאריך אינו תקין.");
  }
  if (b.urgent !== undefined) out.urgent = b.urgent === true;
  return out;
}

const MAX_IMAGE = 2_000_000;
/** A note, or the proof of a finished task: words, a screenshot, or both. */
export function cleanNote(b, empty) {
  const body = String(b?.body ?? "").replace(/\r\n/g, "\n").trim() || null;
  if (body && body.length > 3000) throw new InputError("הטקסט ארוך מדי (עד 3,000 תווים).");
  let image = null;
  if (b?.image) {
    const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+=*)$/.exec(String(b.image)), bytes = m && Buffer.from(m[2], "base64");
    const kind = !bytes ? "" : bytes[0] === 0xff && bytes[1] === 0xd8 ? "jpeg" : bytes.subarray(1, 4).toString("latin1") === "PNG" ? "png" : bytes.subarray(8, 12).toString("latin1") === "WEBP" ? "webp" : "";
    if (!kind || kind !== m[1]) throw new InputError("הקובץ אינו תמונה.");
    if (bytes.length > MAX_IMAGE) throw new InputError("התמונה גדולה מדי.");
    image = { mime: "image/" + kind, data: m[2] };
  }
  if (!body && !image) throw new InputError(empty);
  return { body, image };
}

export function createTaskHandlers({ getClient, adminEmails, team = async () => [], notify = async () => {}, sync = async () => {}, now = Date.now, log = console }) {
  const handler = makeHandler("admin/tasks", log, "supabase_setup_v22.sql");
  const table = () => getClient().from("tasks");
  const iso = (t = now()) => new Date(t).toISOString();
  const admins = [...new Set(adminEmails.map((e) => e.toLowerCase()))];
  const idOf = (req) => { if (!UUID.test(req.params.id || "")) throw new InputError("מזהה משימה לא תקין."); return req.params.id; };

  async function people() {
    const [rows, mates] = await Promise.all([getClient().from("admin_people").select("email,name").then(rowsOf), team()]);
    const chosen = new Map(rows.map((r) => [r.email, r.name]));
    return [...admins.map((email) => ({ email, name: chosen.get(email) || defaultName(email) })),
      ...mates.filter((m) => !admins.includes(m.email)).map((m) => ({ email: m.email, name: chosen.get(m.email) || m.name }))];
  }
  const mayHave = async (b) => b?.assignees === undefined ? admins : (await people()).map((p) => p.email);
  const theirs = (req, t) => !req.person || t.created_by === req.adminEmail.toLowerCase() || t.assignees.includes(req.adminEmail.toLowerCase());
  /* Until v22 runs, a task has one assignee and nobody can write notes. */
  const shape = ({ assignee, assignees, ...t }) => ({ ...t, assignees: assignees?.length ? assignees : assignee ? [assignee] : [] });
  const notes = () => getClient().from("task_notes");
  async function allTasks() {
    const [tasks, written] = await Promise.all([
      allRows(() => table().select("*").order("created_at", { ascending: false }).order("id"), MAX_TASKS),
      allRows(() => notes().select("task_id,author,created_at").neq("kind", "event").order("created_at").order("id"), MAX_ROWS)
        .catch((err) => { if (!err.missingTable) log.error("[admin/tasks] notes:", err?.message); return []; }),
    ]);
    const by = new Map();
    for (const w of written) by.set(w.task_id, { n: (by.get(w.task_id)?.n || 0) + 1, last_by: w.author, last_at: w.created_at });
    return tasks.map((t) => ({ ...shape(t), notes: by.get(t.id) || { n: 0 } }));
  }
  async function taskOf(req) {
    const [t] = rowsOf(await table().select("*").eq("id", idOf(req)));
    if (!t || !theirs(req, shape(t))) throw new InputError("המשימה לא נמצאה. אולי היא נמחקה.", 404);
    return shape(t);
  }
  const visible = async (req) => (await allTasks()).filter((t) => theirs(req, t));
  async function write(taskId, author, kind, { body, image }) {
    const [note] = rowsOf(await notes().insert({ task_id: taskId, author, kind, body, has_image: Boolean(image), created_at: iso() }).select("*"));
    if (image) {
      try { rowsOf(await getClient().from("task_images").insert({ note_id: note.id, ...image })); }
      catch (err) { await notes().delete().eq("id", note.id); throw err; }
    }
    return note;
  }
  const CLOSED = new Set(["done", "cancelled"]);

  /* Told to everyone the task belongs to and to whoever added it, never to the one who did it. */
  const cut = (s, n) => s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s;
  async function tell(req, task, to, title, body) {
    const me = req.adminEmail.toLowerCase(), who = to.filter((e) => e && e !== me && !e.startsWith("channel:"));
    if (!who.length) return;
    try {
      const by = (await people()).find((p) => p.email === me)?.name || defaultName(me);
      await notify(who, "tasks", "tasks", { title: cut(title, 90), body: cut(body(by), 160), url: "/#tasks", tag: `task-${task.id}` });
    } catch (err) { log.error("[admin/tasks] notify:", err?.message); }
  }
  const given = (req, task, to) => tell(req, task, to, `משימה חדשה: ${task.title}`, (by) => `${task.urgent ? "דחוף. " : ""}מאת ${by}${task.due_on ? `, עד ${task.due_on.split("-").reverse().slice(0, 2).map(Number).join(".")}` : ""}.`);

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
    /** Of the caller alone, for the phone's widget. */
    mine: async (req) => (await visible(req)).filter((t) => t.assignees.includes(req.adminEmail.toLowerCase())),
    list: handler(async (req, res) => {
      await sync();
      const [who, tasks] = await Promise.all([people(), visible(req)]);
      res.json({ ok: true, me: req.adminEmail.toLowerCase(), people: who, tasks });
    }),

    save: handler(async (req, res) => {
      const isNew = !req.params.id, b = req.body || {}, row = cleanTask(b, await mayHave(b), isNew), me = req.adminEmail.toLowerCase();
      if (isNew && row.status === "done") throw new InputError("משימה מסיימים אחרי שהיא נוספה, עם תיאור או צילום מסך של מה שבוצע.");
      if (row.status) row.done_at = row.status === "done" ? iso() : null;
      if (isNew) {
        const [task] = rowsOf(await table().insert({ ...row, created_by: me }).select("*"));
        await given(req, task, shape(task).assignees);
        return res.status(201).json({ ok: true, task: { ...shape(task), notes: { n: 0 } } });
      }
      if (!Object.keys(row).length) throw new InputError("אין מה לשמור.");
      const was = row.status || row.assignees || req.person ? await taskOf(req) : null;
      if (row.status === "done") {
        if (was.status === "done") delete row.done_at;
        else await write(was.id, me, "proof", cleanNote(req.body.proof, "כדי לסיים משימה צריך לכתוב מה בוצע או לצרף צילום מסך."));
      }
      const [task] = rowsOf(await table().update({ ...row, updated_at: iso() }).eq("id", idOf(req)).select("*"));
      if (!task) throw new InputError("המשימה לא נמצאה. אולי היא נמחקה.", 404);
      if (row.status && CLOSED.has(was.status) && !CLOSED.has(row.status)) await write(task.id, me, "event", { body: "המשימה נפתחה מחדש." });
      const { assignees } = shape(task), added = row.assignees ? assignees.filter((a) => !was.assignees.includes(a)) : [];
      await given(req, task, added);
      if (["done", "stuck"].includes(row.status) && was.status !== row.status)
        await tell(req, task, [...new Set([task.created_by, ...assignees])].filter((a) => !added.includes(a)), `${row.status === "done" ? "הסתיימה" : "נתקעה"}: ${task.title}`, (by) => `עודכן על ידי ${by}.`);
      res.json({ ok: true, task: shape(task) });
    }),

    /* The caller becomes the one responsible; a closed task goes back to work. The notes say who had it. */
    take: handler(async (req, res) => {
      const me = req.adminEmail.toLowerCase(), was = await taskOf(req), who = await people();
      const before = [...new Set(was.assignees.filter((a) => a !== me).map((a) => who.find((p) => p.email === a)?.name || defaultName(a)))];
      const [task] = rowsOf(await table().update({ assignees: [me], ...(CLOSED.has(was.status) ? { status: "doing", done_at: null } : {}), updated_at: iso() }).eq("id", was.id).select("*"));
      if (!task) throw new InputError("המשימה לא נמצאה. אולי היא נמחקה.", 404);
      await write(was.id, me, "event", { body: `האחריות על המשימה עברה לכאן.${before.length ? ` לפני כן: ${before.join(", ")}.` : ""}${CLOSED.has(was.status) ? " המשימה נפתחה מחדש." : ""}` });
      await tell(req, task, [...new Set([task.created_by, ...was.assignees])], `האחריות עברה: ${task.title}`, (by) => `עכשיו זה אצל ${by}.`);
      res.json({ ok: true, task: shape(task) });
    }),

    notes: handler(async (req, res) => {
      const { id } = await taskOf(req);
      res.json({ ok: true, notes: rowsOf(await notes().select("*").eq("task_id", id).order("created_at").order("id")) });
    }),
    addNote: handler(async (req, res) => {
      const note = cleanNote(req.body, "אין מה לשלוח."), task = await taskOf(req);
      const written = await write(task.id, req.adminEmail.toLowerCase(), "note", note);
      await tell(req, task, [...new Set([task.created_by, ...task.assignees])], `הערה על: ${task.title}`, (by) => `${by}: ${note.body || "צילום מסך"}`);
      res.status(201).json({ ok: true, note: written });
    }),
    /* Only one's own words, and never the proof of a finished task. */
    removeNote: handler(async (req, res) => {
      const [gone] = rowsOf(await notes().delete().eq("id", idOf(req)).eq("author", req.adminEmail.toLowerCase()).eq("kind", "note").select("id"));
      if (!gone) throw new InputError("אפשר למחוק רק הערה שלך.", 404);
      res.json({ ok: true });
    }),
    image: handler(async (req, res) => {
      if (req.person) {
        const [n] = rowsOf(await notes().select("task_id").eq("id", idOf(req)));
        if (!n) throw new InputError("התמונה לא נמצאה.", 404);
        await taskOf({ person: req.person, adminEmail: req.adminEmail, params: { id: n.task_id } });
      }
      const [i] = rowsOf(await getClient().from("task_images").select("mime,data").eq("note_id", idOf(req)));
      if (!i) throw new InputError("התמונה לא נמצאה.", 404);
      res.json({ ok: true, image: `data:${i.mime};base64,${i.data}` });
    }),

    remove: handler(async (req, res) => {
      if (req.person && (await taskOf(req)).created_by !== req.adminEmail.toLowerCase()) throw new InputError("אפשר למחוק רק משימה שנוספה על ידך.", 403);
      /* A channel keeps its list; what it closed stays on record, and one it still lists would come back. */
      const [kept] = rowsOf(await table().select("created_by").eq("id", idOf(req)));
      if (kept?.created_by?.startsWith("channel:")) throw new InputError("משימה של ערוץ לא מוחקים. אפשר להעביר אותה ל״בוטלה״.", 409);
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
      /* A room the person was not given is not read at all, and the page leaves its part out. */
      const part = (name, room, run, missing) => room && !mayOpen(req, room) ? Promise.resolve(null) : run().then((value) => ({ value }), (err) => {
        if (!err.missingTable) log.error(`[admin/home] ${name}:`, err?.message);
        return { error: err.missingTable ? missing : "החלק הזה לא נטען. אפשר לנסות שוב ברענון." };
      });
      const [tasks, meeting, stats, birthday] = await Promise.all([
        part("tasks", "tasks", async () => { const [who, tasks] = await Promise.all([people(), visible(req)]); return { people: who, tasks }; },
          "עמדת המשימות תיפתח אחרי הרצת supabase_setup_v21.sql ב-Supabase."),
        part("meeting", "meetings", nextMeeting, "הפגישות יופיעו אחרי הרצת supabase_setup_v20.sql ב-Supabase."),
        part("stats", "outreach", async () => {
          const [replies, accepted] = await Promise.all([count("outreach_contacts", "replied_at"), count("outreach_contacts", "accepted_at")]);
          return { replies, accepted };
        }),
        part("birthday", null, async () => {
          const born = rowsOf(await getClient().from("admin_profiles").select("details").eq("email", me))[0]?.details?.birthday, today = toLocal(now()).date;
          return Boolean(born) && born.slice(5) === today.slice(5);
        }),
      ]);
      res.json({ ok: true, me, name: tasks?.value?.people.find((p) => p.email === me)?.name || req.person?.name || defaultName(me), tasks, meeting, stats, birthday: birthday.value === true, insights: mayOpen(req, "analytics") });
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
