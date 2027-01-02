/* =============================================================================
   Tasks written by the PEAR channels, into the same `tasks` table as ours
   -----------------------------------------------------------------------------
   A channel cannot hold a secret, so it writes to the Vercel Global Config store the
   outreach agents already use, and replaces its own item whole when something changes:

     tasks_product | tasks_leads | tasks_finance | tasks_code
     { "tasks": [ { "id": "jacket-fix", "title": "...", "status": "doing",
                    "updated_at": "2027-01-02T16:00:00Z", "due_on": "2027-01-14",
                    "urgent": false, "details": "...", "proof": "what was done" } ] }

   sync() copies that into `tasks`: the item's name is the task's topic (its role), the
   row's id comes from role + id so a task is never added twice, and `created_by` is
   "channel:<role>". What an admin changes here stays until the channel writes that task
   with a later updated_at. "done" needs `proof`, as it does for us. A task a channel
   stops listing stays as it is; it closes one by writing "done" or "cancelled".
   ============================================================================= */
import crypto from "node:crypto";
import { rowsOf } from "./admin-handler.js";
import { cleanTime } from "./outreach.js";
import { STATUSES } from "./tasks.js";

export const ROLES = { product: "מוצר", leads: "לידים", finance: "כספים", code: "קוד" };
const MAX_PER_ROLE = 200;
const line = (v, max) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const text = (v, max) => (typeof v === "string" ? v.replace(/\r\n/g, "\n").trim().slice(0, max) || null : null);

export function idFor(role, id) {
  const h = crypto.createHash("sha256").update(`pear-channel:${role}:${id}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** One channel's item -> rows of `tasks` (with their proof), and what was refused. */
export function parseChannel(role, item, nowMs) {
  const rows = [], rejected = [];
  if (item === undefined || item === null) return { rows, rejected };
  if (typeof item !== "object" || !Array.isArray(item.tasks)) return { rows, rejected: [{ role, reason: "the item needs a \"tasks\" list" }] };
  const time = (v) => { try { return cleanTime(v, nowMs); } catch { return null; } };
  const common = time(item.updated_at), seen = new Set();
  item.tasks.slice(0, MAX_PER_ROLE).forEach((t, index) => {
    const bad = (reason) => rejected.push({ role, index, reason });
    const title = line(t?.title, 200), key = line(t?.id, 80), updated_at = time(t?.updated_at) || common;
    if (!title || !key) return bad("needs id and title");
    if (!STATUSES.includes(t.status)) return bad("unknown status");
    if (!updated_at) return bad("needs updated_at");
    if (seen.has(key)) return bad("same id twice");
    const proof = text(t.proof, 3000);
    if (t.status === "done" && !proof) return bad("done needs proof: a few words on what was done");
    seen.add(key);
    const due = line(t.due_on, 10), day = /^\d{4}-\d{2}-\d{2}$/.test(due) && new Date(due + "T00:00:00Z").toJSON()?.slice(0, 10) === due;
    rows.push({ proof, row: { id: idFor(role, key), title, topic: ROLES[role], status: t.status, details: text(t.details, 5000),
      due_on: day ? due : null, urgent: t.urgent === true, updated_at, done_at: t.status === "done" ? updated_at : null } });
  });
  return { rows, rejected };
}

export function createChannelTasks({ getClient, env = process.env, now = Date.now, log = console, fetchImpl = fetch }) {
  let seen = null;                                     // the content this instance copied last
  async function read(connection) {
    const url = new URL(connection), token = url.searchParams.get("token");
    if (url.protocol !== "https:" || !["global-config.vercel.com", "edge-config.vercel.com"].includes(url.hostname) || !token) throw new Error("not a Global Config connection string");
    const query = Object.keys(ROLES).map((r) => `key=tasks_${r}`).join("&");
    const res = await fetchImpl(`${url.origin}${url.pathname}/items?${query}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(3_000) });
    if (!res.ok) throw new Error(`Global Config answered ${res.status}`);
    return res.json();
  }

  async function copy(role, { row, proof }, old) {
    const db = getClient(), author = `channel:${role}`;
    let written;
    if (!old) written = rowsOf(await db.from("tasks").upsert({ ...row, created_by: author }, { onConflict: "id", ignoreDuplicates: true }).select("id"));
    else {
      const same = ["title", "status", "details", "due_on", "urgent"].every((k) => (old[k] ?? null) === row[k]);
      if (same || Date.parse(row.updated_at) <= Date.parse(old.updated_at)) return 0;
      const { id, topic, ...change } = row;            // the role stays as it was filed
      if (old.status === "done" && row.status === "done") delete change.done_at;
      written = rowsOf(await db.from("tasks").update(change).eq("id", id).lt("updated_at", row.updated_at).select("id"));
    }
    if (written.length && row.status === "done" && old?.status !== "done")
      rowsOf(await db.from("task_notes").insert({ task_id: row.id, author, kind: "proof", body: proof, has_image: false, created_at: row.updated_at }));
    return written.length;
  }

  return {
    /** Never throws: the tasks screen must open whether or not the channels' lists can be read. */
    async sync() {
      const connection = env.GLOBAL_CONFIG || env.EDGE_CONFIG;
      if (!connection) return;
      try {
        const items = await read(connection), hash = JSON.stringify(items);
        if (hash === seen) return;
        const parsed = Object.keys(ROLES).map((role) => ({ role, ...parseChannel(role, items?.[`tasks_${role}`], now()) }));
        const ids = parsed.flatMap((p) => p.rows.map((r) => r.row.id));
        const old = new Map(ids.length ? rowsOf(await getClient().from("tasks").select("id,title,status,details,due_on,urgent,updated_at").in("id", ids)).map((t) => [t.id, t]) : []);
        let n = 0;
        for (const p of parsed) for (const r of p.rows) n += await copy(p.role, r, old.get(r.row.id));
        seen = hash;
        const rejected = parsed.flatMap((p) => p.rejected);
        if (n || rejected.length) log.log(`[admin/channel-tasks] ${n} written, ${rejected.length} rejected ${JSON.stringify(rejected.slice(0, 20))}`);
      } catch (err) { log.error("[admin/channel-tasks]", err?.message); }
    },
  };
}
