import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createWidget, loader, sortTasks, thenNext } from "../lib/widget.js";

const NOW = Date.parse("2026-12-31T12:00:00Z"), OWNER = "yair@pear.test", MATE = "dana@pear.test", FOX = "ron@fox.test";
const T = (n) => `00000000-0000-4000-8000-00000000000${n}`;
function base(tables) {
  let id = 0;
  return { tables, from(name) {
    const tests = [], all = () => tables[name] = tables[name] || []; let run = () => all().filter((r) => tests.every((t) => t(r))), head = false;
    const where = (t) => { tests.push(t); return q; };
    const q = { select: (_c, o) => { head = o?.head; return q; }, order: () => q, limit: () => q, eq: (k, v) => where((r) => r[k] === v), neq: (k, v) => where((r) => r[k] !== v), gte: (k, v) => where((r) => r[k] >= v), is: (k) => where((r) => r[k] == null),
      insert(row) { run = () => { const r = { id: T(++id), ...row }; all().push(r); return [r]; }; return q; },
      update(row) { const pick = run; run = () => pick().map((r) => Object.assign(r, row)); return q; },
      delete() { const pick = run; run = () => { const gone = pick(); tables[name] = all().filter((r) => !gone.includes(r)); return gone; }; return q; },
      then: (ok, bad) => Promise.resolve().then(() => { const data = run(); return head ? { count: data.length } : { data }; }).then(ok, bad) };
    return q;
  } };
}
function rig({ env = "production" } = {}) {
  const people = { [MATE]: { email: MATE, active: true, kind: "team", access: ["tasks"] }, [FOX]: { email: FOX, active: true, kind: "brand", access: [] } }, clock = { now: NOW };
  const task = (n, o) => ({ id: T(n), title: "t" + n, details: "secret details", status: "todo", urgent: false, due_on: null, assignees: [OWNER], ...o });
  const tasks = [task(1), task(2, { due_on: "2026-12-30" }), task(3, { status: "done" }), task(4, { assignees: [MATE] })];
  const db = base({ meetings: [{ id: "m", brand_name: "FOX", contact_email: "x@fox.test", starts_at: "2026-12-31T13:00:00.000Z", duration_min: 30, status: "sent" }], sessions: [{ id: 1, created_at: "2026-12-31T08:00:00.000Z" }] });
  const w = createWidget({ getClient: () => db, owners: [OWNER], find: async (e) => people[e] || null, myTasks: async (r) => tasks.filter((t) => t.assignees.includes(r.adminEmail)), code: "v1", env, now: () => clock.now, log: { error() {} } });
  return { w, db, people, clock };
}
async function call(step, { token, host = "admin.pear.test", ...req } = {}) {
  const res = { headersSent: false, code: 200, set() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; this.headersSent = true; } };
  const r = { params: {}, body: {}, get: (h) => ({ authorization: token && "Bearer " + token, host })[h], ...req }; let next = false;
  await thenNext(step)(r, res, () => { next = true; }); return { ...res, req: r, next };
}
const codeOf = (script) => /CODE = "([^"]+)"/.exec(script)[1];
async function connected(r, email) { const { body } = await call(r.w.connect, { adminEmail: email }); return (await call(r.w.pair, { body: { code: codeOf(body.script), device: "iPhone" } })).body.token; }
async function read(r, token) { const a = await call(r.w.auth, { token }); return a.next ? { ...await call(r.w.data, a.req), req: a.req } : a; }

test("a code opens one phone, once, for half an hour; nothing usable is stored", async () => {
  const r = rig(), { body } = await call(r.w.connect, { adminEmail: OWNER }), code = codeOf(body.script);
  assert.match(body.script, /BASE = "https:\/\/admin\.pear\.test"/);
  assert.equal((await call(r.w.pair, { body: { code: "nope" } })).code, 401);
  assert.equal((await call(r.w.pair, { body: {} })).code, 401);
  const { token } = (await call(r.w.pair, { body: { code } })).body;
  assert.equal((await call(r.w.pair, { body: { code } })).code, 401);
  assert.ok(!JSON.stringify(r.db.tables.admin_widgets).includes(token) && !JSON.stringify(r.db.tables.admin_widgets).includes(code));
  const late = codeOf((await call(r.w.connect, { adminEmail: OWNER })).body.script); r.clock.now += 31 * 60_000;
  assert.equal((await call(r.w.pair, { body: { code: late } })).code, 401);
});

test("what the phone reads: the person's own open tasks and their rooms, without details or contacts", async () => {
  const r = rig(), mine = await read(r, await connected(r, OWNER)), text = JSON.stringify(mine.body);
  assert.deepEqual(mine.body.tasks.list.map((t) => t.title), ["t2", "t1"]);
  assert.deepEqual([mine.body.tasks.late, mine.body.meetings[0].time, mine.body.tried], [1, "15:00", { today: 1, week: 1 }]);
  assert.ok(!/secret|x@fox/.test(text));
  const mate = (await read(r, await connected(r, MATE))).body;
  assert.deepEqual([mate.tasks.list.map((t) => t.title), mate.meetings, mate.tried], [["t4"], null, null]);
});

test("closed at once: suspended, removed, a brand's person, disconnected, another environment", async () => {
  const r = rig(), token = await connected(r, MATE);
  r.people[MATE].active = false; assert.equal((await read(r, token)).code, 401);
  r.people[MATE].active = true; assert.equal((await read(r, token)).code, 200);
  delete r.people[MATE]; assert.equal((await read(r, token)).code, 401);
  assert.equal((await read(r, await connected(r, FOX))).code, 401);
  const own = await connected(r, OWNER), [phone] = (await call(r.w.show, { adminEmail: OWNER })).body.phones;
  await call(r.w.disconnect, { adminEmail: MATE, body: { id: phone.id } }); assert.equal((await read(r, own)).code, 200);
  await call(r.w.disconnect, { adminEmail: OWNER, body: { id: phone.id } }); assert.equal((await read(r, own)).code, 401);
  const lost = await connected(r, OWNER); await r.w.forget(OWNER); assert.equal((await read(r, lost)).code, 401);
  const live = await connected(r, OWNER), preview = rig({ env: "preview" }); preview.db.tables.admin_widgets = r.db.tables.admin_widgets;
  assert.equal((await read(preview, live)).code, 401);
  for (const bad of [undefined, "", "x".repeat(43)]) assert.equal((await read(r, bad)).code, 401);
});

test("the token changes only the status of an own open task", async () => {
  const r = rig(), { req } = await call(r.w.auth, { token: await connected(r, OWNER) });
  const ask = (n, body) => call(r.w.onlyStatus, { ...req, params: { id: T(n) }, body });
  assert.deepEqual((await ask(1, { status: "doing", title: "x", assignees: [] })).req.body, { status: "doing" });
  assert.deepEqual((await ask(1, { status: "done", proof: "did it" })).req.body, { status: "done", proof: { body: "did it" } });
  for (const n of [3, 4]) assert.equal((await ask(n, { status: "doing" })).code, 404);
});

test("order, and a script that parses", () => {
  const t = (id, o) => ({ id, status: "todo", due_on: null, ...o });
  assert.deepEqual(sortTasks([t("a"), t("b", { status: "doing" }), t("c", { due_on: "2026-12-31" }), t("d", { urgent: true }), t("e", { due_on: "2026-12-01" })], "2026-12-31").map((x) => x.id), ["e", "d", "c", "b", "a"]);
  const Run = Object.getPrototypeOf(async function () {}).constructor;
  new Run(loader("https://a.test", "c")); new Run("BASE", "CODE", "FILE", fs.readFileSync(new URL("../pear-widget-ios.js", import.meta.url), "utf8"));
});

test("the tapped page waits for that person's app, once and for two minutes", async () => {
  const r = rig(), auth = await call(r.w.auth, { token: await connected(r, OWNER) }), tap = (room) => call(r.w.open, { ...auth.req, body: { room } });
  const taken = async (e) => (await call(r.w.opened, { adminEmail: e })).body.room;
  assert.equal((await tap("//evil.test")).code, 400);
  await tap("meetings"); assert.deepEqual([await taken(MATE), await taken(OWNER), await taken(OWNER)], [null, "meetings", null]);
  await tap("tasks"); r.clock.now += 121_000; assert.equal(await taken(OWNER), null);
});
