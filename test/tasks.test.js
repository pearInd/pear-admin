import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanNote, cleanTask, createTaskHandlers, defaultName } from "../lib/tasks.js";

const A = ["yair@pear.test", "itai@pear.test"], NOW = Date.parse("2026-12-31T08:00:00Z");
const ID = "10fc3fff-37b4-4206-89d5-b48b3a19522a";

test("a task is checked: a title, a known status, an admin, a real day", () => {
  assert.deepEqual(cleanTask({ title: "  a \n b ", assignees: ["Yair@pear.test", "yair@pear.test", A[1]], topic: "", due_on: "" }, A, true),
    { title: "a b", assignees: A, topic: "כללי", due_on: null });
  assert.deepEqual(cleanTask({ status: "stuck" }, A, false), { status: "stuck" });
  for (const bad of [{}, { title: " " }, { title: "x".repeat(201) }, { title: "a", status: "x" }, { title: "a", assignees: [A[0], "other@x.co"] }, { title: "a", assignees: "x" },
    { title: "a", due_on: "2027-02-30" }, { title: "a", due_on: "soon" }]) assert.throws(() => cleanTask(bad, A, true), JSON.stringify(bad));
});

/* Every call is recorded; `answer(table, calls)` decides what comes back. */
function fake(answer) {
  const seen = [];
  return { seen, from(table) {
    const calls = [];
    const q = new Proxy({}, { get: (_, k) => k === "then"
      ? (ok, bad) => { seen.push([table, calls]); return Promise.resolve(answer(table, calls)).then(ok, bad); }
      : (...a) => { calls.push([k, ...a]); return q; } });
    return q;
  } };
}
const call = async (h, req) => {
  const res = { code: 200, set() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; } };
  await h({ params: {}, body: {}, adminEmail: A[0], ...req }, res); return res;
};
const make = (db) => createTaskHandlers({ getClient: () => db, adminEmails: A, now: () => NOW, log: { error() {} } });

/* One task with a history: what was written, and what the task became. */
function one(task) {
  const wrote = [];
  const db = fake((table, calls) => {
    const arg = (k) => calls.find((c) => c[0] === k)?.[1];
    if (table === "admin_people") return { data: [] };
    if (table === "tasks") { const p = arg("update"); if (p) Object.assign(task, p); return { data: [{ ...task }] }; }
    const row = arg("insert"); if (row) wrote.push([table, row]);
    return { data: row ? [{ id: ID, ...row }] : [] };
  });
  return { task, wrote, t: make(db) };
}
const JPEG = "data:image/jpeg;base64," + Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3]).toString("base64");

test("done needs proof; the proof is kept, the time is stamped, and reopening clears it", async () => {
  const { task, wrote, t } = one({ id: ID, status: "doing", assignees: [A[1]] });
  const set = (body) => call(t.save, { params: { id: ID }, body });
  for (const proof of [undefined, { body: "  " }, { image: "data:text/html;base64,AAAA" }]) assert.equal((await set({ status: "done", proof })).code, 400);
  assert.deepEqual([task.status, wrote.length], ["doing", 0]);
  assert.equal((await set({ status: "done", proof: { image: JPEG } })).code, 200);
  assert.deepEqual([task.status, task.done_at, wrote.map(([n, r]) => [n, r.kind ?? r.mime])], ["done", new Date(NOW).toISOString(), [["task_notes", "proof"], ["task_images", "image/jpeg"]]]);
  await set({ title: "a" }); assert.equal(task.done_at, new Date(NOW).toISOString());
  await set({ status: "doing" });
  assert.deepEqual([task.done_at, wrote.at(-1)[1].kind], [null, "event"]);
  assert.equal((await call(t.save, { body: { title: "a", status: "done" } })).code, 400);
});

test("taking a finished task: mine alone, open again, and the notes say who had it", async () => {
  const { task, wrote, t } = one({ id: ID, status: "done", done_at: "x", assignees: [A[1]] });
  await call(t.take, { params: { id: ID } });
  assert.deepEqual([task.assignees, task.status, task.done_at], [[A[0]], "doing", null]);
  assert.match(wrote[0][1].body, /איתי.*נפתחה מחדש/);
  const open = one({ id: ID, status: "waiting", assignees: [] }); await call(open.t.take, { params: { id: ID } });
  assert.equal(open.task.status, "waiting");
});

test("a note: words or a real picture; the author is the caller; only my own can go", async () => {
  assert.throws(() => cleanNote({}, "x")); assert.throws(() => cleanNote({ image: JPEG.replace("jpeg", "png") }, "x"));
  assert.throws(() => cleanNote({ image: "data:image/svg+xml;base64,PHN2Zz4=" }, "x"));
  const { wrote, t } = one({ id: ID, status: "todo", assignees: [] });
  await call(t.addNote, { params: { id: ID }, body: { body: " שלום ", author: A[1], kind: "proof" } });
  assert.deepEqual([wrote[0][1].author, wrote[0][1].kind, wrote[0][1].body], [A[0], "note", "שלום"]);
  const db = fake(() => ({ data: [] })); assert.equal((await call(make(db).removeNote, { params: { id: ID } })).code, 404);
  assert.deepEqual(db.seen[0][1].filter((c) => c[0] === "eq").map((c) => c.slice(1)), [["id", ID], ["author", A[0]], ["kind", "note"]]);
});

test("the list: a v21 row keeps its one assignee, notes are counted, a missing notes table costs only the notes", async () => {
  const rows = (table) => table === "tasks" ? { data: [{ id: ID, assignee: A[1] }] } : table === "admin_people" ? { data: [] } : null;
  const with_ = await call(make(fake((n) => rows(n) || { data: [{ task_id: ID, author: A[1], created_at: "1" }, { task_id: ID, author: A[0], created_at: "2" }] })).list, {});
  assert.deepEqual(with_.body.tasks, [{ id: ID, assignees: [A[1]], notes: { n: 2, last_by: A[0], last_at: "2" } }]);
  const without = await call(make(fake((n) => rows(n) || { error: { code: "PGRST205", message: "x" } })).list, {});
  assert.deepEqual(without.body.tasks[0].notes, { n: 0 });
});

test("the home page: a missing tasks table does not hide the meeting or the numbers", async () => {
  const db = fake((table, calls) => {
    if (table === "tasks" || table === "admin_people") return { error: { code: "PGRST205", message: "no table" } };
    if (table === "meetings") return { data: [
      { id: "over", starts_at: "2026-12-31T07:00:00Z", duration_min: 30 },
      { id: "on now", starts_at: "2026-12-31T07:45:00Z", duration_min: 30 }] };
    return { count: calls.some(([, c]) => c === "replied_at") ? 4 : 9 };
  });
  const { body } = await call(make(db).home, {});
  assert.match(body.tasks.error, /v21/);
  assert.deepEqual([body.name, body.meeting.value.id, body.meeting.value.time, body.stats.value.accepted, body.stats.value.replies], ["יאיר", "on now", "09:45", 9, 4]);
});

test("names: the chosen one, else from the address; renaming touches only the caller", async () => {
  assert.deepEqual([defaultName("Itai@x.co"), defaultName("dana.l@x.co")], ["איתי", "dana.l"]);
  const db = fake((table) => ({ data: table === "admin_people" ? [{ email: A[1], name: "איתי כ" }] : [] })), t = make(db);
  assert.deepEqual((await call(t.list, {})).body.people.map((p) => p.name), ["יאיר", "איתי כ"]);
  db.seen.length = 0;
  await call(t.rename, { body: { name: "יאיר ג", email: A[1] } });
  assert.equal(db.seen[0][1][0][1].email, A[0]);
  assert.equal((await call(t.rename, { body: { name: " " } })).code, 400);
});

test("a missing table names v22; a task that is gone is a 404", async () => {
  const gone = await call(make(fake(() => ({ data: [] }))).remove, { params: { id: ID } });
  const missing = await call(make(fake(() => ({ error: { code: "42P01", message: "x" } }))).list, {});
  assert.equal(gone.code, 404); assert.equal(missing.code, 503); assert.match(missing.body.message, /supabase_setup_v22/);
});

test("a teammate has only their own tasks; another's answers as if it did not exist", async () => {
  const mate = "mate@pear.test", as = { adminEmail: mate, person: { kind: "team", access: ["tasks"], name: "Mate" } };
  const rows = { [ID]: { id: ID, title: "theirs", status: "todo", assignees: [mate], created_by: A[0], created_at: "2026-12-31" }, [ID.replace("1", "2")]: { id: ID.replace("1", "2"), title: "secret", status: "todo", assignees: [A[0]], created_by: A[0], created_at: "2026-12-31" } };
  const other = ID.replace("1", "2"), wrote = [];
  const db = fake((table, calls) => {
    const eq = calls.find((c) => c[0] === "eq")?.[2], did = calls.find((c) => ["insert", "update", "delete"].includes(c[0]));
    if (did) wrote.push([table, did[0], eq]);
    if (table === "tasks") return { data: eq ? [rows[eq]] : Object.values(rows) };
    if (table === "task_notes" && calls.some((c) => c[0] === "eq" && c[1] === "id")) return { data: [{ id: eq, task_id: other }] };
    if (table === "task_notes" && did) return { data: [{ id: ID }] };
    if (table === "task_images") return { data: [{ mime: "image/png", data: "SECRET" }] };
    return { data: [] };
  });
  const t = createTaskHandlers({ getClient: () => db, adminEmails: A, team: async () => [{ email: mate, name: "Mate" }], now: () => NOW, log: { error() {} } });
  assert.deepEqual((await call(t.list, as)).body.tasks.map((x) => x.title), ["theirs"]);
  assert.equal((await call(t.list, {})).body.tasks.length, 2);
  for (const [h, body] of [["save", { title: "x" }], ["save", { status: "stuck" }], ["take"], ["notes"], ["addNote", { body: "x" }], ["remove"], ["image"]])
    assert.equal((await call(t[h], { ...as, params: { id: other }, body: body || {} })).code, 404, h);
  assert.equal((await call(t.remove, { ...as, params: { id: ID } })).code, 403);
  assert.deepEqual(wrote, []);
  assert.equal((await call(t.save, { ...as, params: { id: ID }, body: { status: "doing", assignees: [mate, A[1]] } })).code, 200);
  const home = (await call(t.home, as)).body;
  assert.deepEqual([home.meeting, home.stats, home.insights, home.tasks.value.tasks.length, home.name], [null, null, false, 1, "Mate"]);
});
