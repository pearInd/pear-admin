/* =============================================================================
   The Claude connector: PEAR's tasks as three tools (MCP, streamable HTTP)
   -----------------------------------------------------------------------------
   Reads and writes the same `tasks` table as the admin's tasks screen (lib/tasks.js).
   The task's role is its topic. Stateless: every POST is answered on its own, as
   JSON. Who may call it is decided before this file is reached (lib/oauth.js).
   Nothing here deletes, assigns people or sends a notification.
   ============================================================================= */
import { InputError, allRows, rowsOf } from "./admin-handler.js";
import { ROLES } from "./channel-tasks.js";
import { STATUSES, cleanNote, cleanTask, defaultName } from "./tasks.js";

const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];
const CLOSED = new Set(["done", "cancelled"]);
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAX_LIST = 300;

const role = { type: "string", enum: Object.keys(ROLES), description: "product, leads, finance or code" };
const fields = {
  title: { type: "string", description: "What the task is, up to 200 characters" },
  details: { type: "string" },
  status: { type: "string", enum: STATUSES },
  due_on: { type: "string", description: "YYYY-MM-DD, or empty to clear" },
  urgent: { type: "boolean" },
};
const CARE = "Write in Hebrew. More than one person reads this screen, so word security matters without detail and never put keys or passwords in it.";
export const TOOLS = [
  { name: "list_tasks", description: "PEAR's tasks, as on admin.pear-ai.io/#tasks. Open ones unless include_closed. With id: that task and its notes.",
    inputSchema: { type: "object", properties: { role, status: fields.status, include_closed: { type: "boolean" }, id: { type: "string" } } },
    annotations: { readOnlyHint: true, openWorldHint: false } },
  { name: "create_task", description: `Add a task under your role. An open task with the same title is returned instead of added twice. ${CARE}`,
    inputSchema: { type: "object", properties: { role, ...fields }, required: ["role", "title"] },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } },
  { name: "update_task", description: `Change a task's status or text, or add a note. "done" needs proof: a few words on what was done. role is yours, the writer's. ${CARE}`,
    inputSchema: { type: "object", properties: { role, id: { type: "string" }, ...fields, proof: { type: "string" }, note: { type: "string" }, new_role: role }, required: ["role", "id"] },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } },
];

export function createMcp({ getClient, now = Date.now, log = console }) {
  const table = () => getClient().from("tasks");
  const notes = () => getClient().from("task_notes");
  const iso = () => new Date(now()).toISOString();
  const roleOf = (topic) => Object.keys(ROLES).find((r) => ROLES[r] === topic) || null;
  const name = (a) => a?.startsWith("channel:") ? a : a ? defaultName(a) : a;
  const shape = (t) => ({
    id: t.id, title: t.title, role: roleOf(t.topic), topic: t.topic, status: t.status, urgent: Boolean(t.urgent), due_on: t.due_on || null,
    details: t.details || null, assignees: (t.assignees || []).map(name), added_by: name(t.created_by), updated_at: t.updated_at, done_at: t.done_at || null,
  });
  const writer = (r) => { if (!Object.hasOwn(ROLES, r)) throw new InputError(`role must be one of: ${Object.keys(ROLES).join(", ")}`); return `channel:${r}`; };
  const byId = async (id) => {
    if (!UUID.test(id || "")) throw new InputError("id must be a task id from list_tasks");
    const [t] = rowsOf(await table().select("*").eq("id", id));
    if (!t) throw new InputError("no task with that id", 404);
    return t;
  };
  const write = async (task_id, author, kind, body) =>
    rowsOf(await notes().insert({ task_id, author, kind, body, has_image: false, created_at: iso() }).select("id"));
  const clean = (args) => cleanTask(Object.fromEntries(Object.keys(fields).filter((k) => args[k] !== undefined).map((k) => [k, args[k]])), [], false);

  const run = {
    async list_tasks(a) {
      if (a.id) {
        const t = await byId(a.id);
        const written = rowsOf(await notes().select("*").eq("task_id", t.id).order("created_at").order("id"));
        return { task: shape(t), notes: written.map((n) => ({ kind: n.kind, by: name(n.author), at: n.created_at, text: n.body, has_image: Boolean(n.has_image) })) };
      }
      const all = await allRows(() => table().select("*").order("created_at", { ascending: false }).order("id"), 3000);
      const found = all.filter((t) => (!a.role || t.topic === ROLES[a.role]) && (a.status ? t.status === a.status : a.include_closed || !CLOSED.has(t.status)));
      return { tasks: found.slice(0, MAX_LIST).map(shape), total: found.length };
    },

    async create_task(a) {
      const author = writer(a.role), row = { ...clean(a), topic: ROLES[a.role] };
      if (!row.title) throw new InputError("title is required");
      if (row.status === "done") throw new InputError("add the task first, then close it with update_task and proof");
      const same = rowsOf(await table().select("*").eq("topic", row.topic).eq("title", row.title)).find((t) => !CLOSED.has(t.status));
      if (same) return { task: shape(same), already_there: true };
      const [task] = rowsOf(await table().insert({ status: "todo", assignees: [], ...row, created_by: author, updated_at: iso() }).select("*"));
      return { task: shape(task), already_there: false };
    },

    async update_task(a) {
      const author = writer(a.role), row = clean(a), was = await byId(a.id);
      if (a.new_role !== undefined) { writer(a.new_role); row.topic = ROLES[a.new_role]; }
      const note = a.note ? cleanNote({ body: a.note }, "empty note").body : null;
      if (!Object.keys(row).length && !note) throw new InputError("nothing to change");
      if (row.status === "done" && was.status !== "done") {
        const proof = cleanNote({ body: a.proof }, "done needs proof: a few words on what was done").body;
        row.done_at = iso();
        await write(was.id, author, "proof", proof);
      } else if (row.status && row.status !== "done") row.done_at = null;
      const [task] = rowsOf(await table().update({ ...row, updated_at: iso() }).eq("id", was.id).select("*"));
      if (!task) throw new InputError("no task with that id", 404);
      if (row.status && CLOSED.has(was.status) && !CLOSED.has(row.status)) await write(was.id, author, "event", "המשימה נפתחה מחדש.");
      if (note) await write(was.id, author, "note", note);
      return { task: shape(task) };
    },
  };

  /** One JSON-RPC message -> its answer, or null when none is owed (a notification). */
  return async function answer(msg) {
    const id = msg?.id;
    const error = (code, message) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
    if (!msg || Array.isArray(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return error(-32600, "Invalid request");
    if (id === undefined) return null;
    const ok = (result) => ({ jsonrpc: "2.0", id, result });
    if (msg.method === "initialize") {
      const asked = msg.params?.protocolVersion;
      return ok({ protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0], capabilities: { tools: {} }, serverInfo: { name: "pear-tasks", title: "PEAR Tasks", version: "1.0.0" } });
    }
    if (msg.method === "ping") return ok({});
    if (msg.method === "tools/list") return ok({ tools: TOOLS });
    if (msg.method !== "tools/call") return error(-32601, "Method not found");
    const tool = msg.params?.name;
    if (!Object.hasOwn(run, tool)) return error(-32602, "Unknown tool");
    try {
      return ok({ content: [{ type: "text", text: JSON.stringify(await run[tool](msg.params.arguments || {})) }] });
    } catch (err) {
      if (!(err instanceof InputError)) log.error(`[mcp] ${tool}:`, err?.message);
      return ok({ isError: true, content: [{ type: "text", text: err instanceof InputError ? err.message : "The task list could not be reached. Try again." }] });
    }
  };
}
