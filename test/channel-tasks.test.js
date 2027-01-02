import { test } from "node:test";
import assert from "node:assert/strict";
import { createChannelTasks, idFor, parseChannel } from "../lib/channel-tasks.js";

const NOW = Date.parse("2027-01-02T18:00:00Z"), AT = "2027-01-02T16:00:00.000Z";

test("a channel's list becomes rows: the role is the topic, done needs proof, bad tasks are left out", () => {
  const { rows, rejected } = parseChannel("code", { tasks: [
    { id: "a", title: " a \n b ", status: "doing", updated_at: AT, due_on: "2027-02-30" },
    { id: "a", title: "twice", status: "todo", updated_at: AT },
    { id: "b", title: "x", status: "done", updated_at: AT }, { id: "c", title: "x", status: "nope", updated_at: AT },
    { id: "d", title: "x", status: "todo" }, { title: "x", status: "todo", updated_at: AT }, null,
  ] }, NOW);
  assert.deepEqual(rows.map((r) => [r.row.id, r.row.title, r.row.topic, r.row.due_on]), [[idFor("code", "a"), "a b", "קוד", null]]);
  assert.equal(rejected.length, 6);
  assert.match(idFor("code", "a"), /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  assert.notEqual(idFor("code", "a"), idFor("leads", "a"));
});

/* A tasks table in memory, as far as sync() uses it. */
function db() {
  const tasks = new Map(), notes = [];
  return { tasks, notes, from(name) {
    let op = "select", val, before, ids, id;
    const q = { select() { return q; }, in(_, v) { ids = v; return q; }, eq(_, v) { id = v; return q; }, lt(_, v) { before = v; return q; },
      upsert(v) { op = "upsert"; val = v; return q; }, update(v) { op = "update"; val = v; return q; }, insert(v) { op = "insert"; val = v; return q; },
      then(ok, bad) {
        let data = [];
        if (op === "insert") notes.push(val);
        else if (op === "upsert") { if (!tasks.has(val.id)) { tasks.set(val.id, { ...val }); data = [{ id: val.id }]; } }
        else if (op === "update") { const t = tasks.get(id); if (t && t.updated_at < before) { Object.assign(t, val); data = [{ id }]; } }
        else data = ids.map((i) => tasks.get(i)).filter(Boolean).map((t) => ({ ...t }));
        return Promise.resolve({ data }).then(ok, bad);
      } };
    return q;
  } };
}

test("sync adds once, takes only later changes, keeps ours until then, and files the proof", async () => {
  const store = db();
  let item = { tasks_code: { tasks: [{ id: "a", title: "t", status: "todo", updated_at: AT }] } };
  const make = () => createChannelTasks({ getClient: () => store, env: { GLOBAL_CONFIG: "https://global-config.vercel.com/ecfg_x?token=t" },
    now: () => NOW, log: { log() {}, error() {} }, fetchImpl: async () => ({ ok: true, json: async () => item }) });
  await make().sync(); await make().sync();
  const row = store.tasks.get(idFor("code", "a"));
  assert.deepEqual([store.tasks.size, row.created_by, row.status], [1, "channel:code", "todo"]);

  Object.assign(row, { status: "doing", updated_at: "2027-01-02T17:00:00.000Z" });   // an admin's change
  await make().sync();
  assert.equal(row.status, "doing");

  item = { tasks_code: { tasks: [{ id: "a", title: "t", status: "done", proof: "fixed", updated_at: "2027-01-02T17:30:00.000Z" }] } };
  await make().sync(); await make().sync();
  assert.deepEqual([row.status, row.done_at, store.notes.map((n) => [n.kind, n.body, n.author])], ["done", "2027-01-02T17:30:00.000Z", [["proof", "fixed", "channel:code"]]]);
});

test("a store that cannot be read does not stop the screen", async () => {
  const errors = [];
  await createChannelTasks({ getClient: () => db(), env: { GLOBAL_CONFIG: "https://global-config.vercel.com/ecfg_x?token=t" },
    log: { log() {}, error: (...a) => errors.push(a) }, fetchImpl: async () => ({ ok: false, status: 500 }) }).sync();
  assert.equal(errors.length, 1);
});
