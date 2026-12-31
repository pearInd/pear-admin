import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanTask, createTaskHandlers, defaultName } from "../lib/tasks.js";

const A = ["yair@pear.test", "itai@pear.test"], NOW = Date.parse("2026-12-31T08:00:00Z");
const ID = "10fc3fff-37b4-4206-89d5-b48b3a19522a";

test("a task is checked: a title, a known status, an admin, a real day", () => {
  assert.deepEqual(cleanTask({ title: "  a \n b ", assignee: "Yair@pear.test", topic: "", due_on: "" }, A, true),
    { title: "a b", assignee: "yair@pear.test", topic: "כללי", due_on: null });
  assert.deepEqual(cleanTask({ status: "stuck" }, A, false), { status: "stuck" });
  for (const bad of [{}, { title: " " }, { title: "x".repeat(201) }, { title: "a", status: "x" }, { title: "a", assignee: "other@x.co" },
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

test("done stamps the time, reopening clears it, other edits leave it alone", async () => {
  const db = fake(() => ({ data: [{ id: ID }] })), t = make(db);
  await call(t.save, { params: { id: ID }, body: { status: "done" } });
  await call(t.save, { params: { id: ID }, body: { status: "doing" } });
  await call(t.save, { params: { id: ID }, body: { title: "a" } });
  const sent = db.seen.map(([, c]) => c[0][1].done_at);
  assert.deepEqual(sent, [new Date(NOW).toISOString(), null, undefined]);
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

test("a missing table names v21; a task that is gone is a 404", async () => {
  const gone = await call(make(fake(() => ({ data: [] }))).remove, { params: { id: ID } });
  const missing = await call(make(fake(() => ({ error: { code: "42P01", message: "x" } }))).list, {});
  assert.equal(gone.code, 404); assert.equal(missing.code, 503); assert.match(missing.body.message, /supabase_setup_v21/);
});
