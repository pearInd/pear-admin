import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { cleanDevice, createPush, dailyText, partOf } from "../lib/push.js";
import { createTaskHandlers } from "../lib/tasks.js";

const A = ["yair@pear.test", "itai@pear.test"], TEAM = "dana@pear.test", FOX = "ron@fox.test";
const pair = () => { const e = crypto.createECDH("prime256v1"); e.generateKeys(); return e; };
const device = (n) => { const ecdh = pair(), auth = crypto.randomBytes(16); return { ecdh, auth, sub: { endpoint: "https://fcm.googleapis.com/fcm/send/" + n, keys: { p256dh: ecdh.getPublicKey("base64url"), auth: auth.toString("base64url") } } }; };
/* What the phone would read (RFC 8291, aes128gcm). */
function opened(d, body) {
  const salt = body.subarray(0, 16), n = body[20], theirs = body.subarray(21, 21 + n), sealed = body.subarray(21 + n);
  const hkdf = (ikm, s, info, len) => Buffer.from(crypto.hkdfSync("sha256", ikm, s, info, len));
  const ikm = hkdf(d.ecdh.computeSecret(theirs), d.auth, Buffer.concat([Buffer.from("WebPush: info\0"), d.ecdh.getPublicKey(), theirs]), 32);
  const c = crypto.createDecipheriv("aes-128-gcm", hkdf(ikm, salt, "Content-Encoding: aes128gcm\0", 16), hkdf(ikm, salt, "Content-Encoding: nonce\0", 12));
  c.setAuthTag(sealed.subarray(-16));
  const text = Buffer.concat([c.update(sealed.subarray(0, -16)), c.final()]);
  return JSON.parse(text.subarray(0, text.lastIndexOf(2)).toString());
}
/* Tables in memory, with only the filters lib/push.js uses. */
function base(tables) {
  const UNIQUE = { push_keys: "id", push_devices: "endpoint", push_sent: "key" };
  return { tables, from(name) {
    const all = tables[name] = tables[name] || [], tests = []; let run = () => ({ data: all.filter((r) => tests.every((t) => t(r))) });
    const where = (t) => { tests.push(t); return q; };
    const q = {
      select: () => q, order: () => q, range: () => q, limit: () => q,
      eq: (k, v) => where((r) => r[k] === v), neq: (k, v) => where((r) => r[k] !== v), in: (k, v) => where((r) => v.includes(r[k])),
      gte: (k, v) => where((r) => r[k] >= v), lt: (k, v) => where((r) => r[k] < v), contains: (k, v) => where((r) => v.every((x) => r[k].includes(x))),
      delete() { run = () => { tables[name] = all.filter((r) => !tests.every((t) => t(r))); return { data: [] }; }; return q; },
      insert(row) { run = () => { const u = UNIQUE[name]; if (u && all.some((r) => r[u] === row[u])) return { error: { code: "23505", message: "dup" } }; all.push(row); return { data: [row] }; }; return q; },
      upsert(row, o) { run = () => { const u = UNIQUE[name], was = all.find((r) => r[u] === row[u]); if (was) { if (!o?.ignoreDuplicates) Object.assign(was, row); } else all.push({ ...row }); return { data: [row] }; }; return q; },
      then: (ok, bad) => Promise.resolve().then(run).then(ok, bad),
    };
    return q;
  } };
}
const people = { [TEAM]: { email: TEAM, active: true, kind: "team", access: ["tasks"] }, [FOX]: { email: FOX, active: true, kind: "brand", access: [] } };
function rig({ tables = {}, now = Date.parse("2026-12-31T07:10:00Z"), status = () => 201 } = {}) {
  const db = base(tables), out = [], clock = { now };
  const push = createPush({ getClient: () => db, owners: A, find: async (e) => people[e] || null, env: "production", now: () => clock.now, log: { error() {} },
    fetchImpl: async (url, o) => { const code = status(url); out.push({ url, headers: o.headers, body: o.body }); return { ok: code < 300, status: code }; } });
  return { db, out, clock, push };
}
const call = async (h, email, body = {}) => { const res = { code: 200, set() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; } }; await h({ params: {}, body, adminEmail: email }, res); return res; };

test("only a browser's own push service is an address to post to", () => {
  const { sub } = device("a");
  assert.equal(cleanDevice(sub).endpoint, sub.endpoint);
  for (const ok of ["https://web.push.apple.com/Qx", "https://updates.push.services.mozilla.com/wpush/v2/x", "https://db5p.notify.windows.com/w/?token=x"]) cleanDevice({ ...sub, endpoint: ok });
  for (const bad of ["http://fcm.googleapis.com/x", "https://127.0.0.1/", "https://fcm.googleapis.com.evil.test/x", "https://fcm.googleapis.com:8443/x", "https://a@fcm.googleapis.com/x", "https://evilpush.apple.com/", "x", undefined])
    assert.throws(() => cleanDevice({ ...sub, endpoint: bad }), String(bad));
  assert.throws(() => cleanDevice({ ...sub, keys: { p256dh: "x", auth: "y" } }));
});

test("one key pair for good; a message opens on its device; a device that is gone is forgotten", async () => {
  const d = device("a"), r = rig(), first = (await call(r.push.show, A[0])).body.key;
  assert.deepEqual([(await call(r.push.show, A[1])).body.key, r.db.tables.push_keys.length], [first, 1]);
  assert.equal((await call(r.push.save, A[0], d.sub)).code, 200);
  assert.equal((await call(r.push.test, A[1], { endpoint: d.sub.endpoint })).code, 404);
  assert.equal((await call(r.push.test, A[0], { endpoint: d.sub.endpoint })).code, 200);
  assert.equal(opened(d, r.out[0].body).title, "PEAR Admin");
  assert.match(r.out[0].headers.Authorization, new RegExp(`k=${first}`));
  const gone = rig({ tables: r.db.tables, status: () => 410 });
  await gone.push.notify([A[0]], "tasks", "tasks", { title: "x" });
  assert.equal(r.db.tables.push_devices.length, 0);
});

test("who is told: their kinds, this environment, and only while they still have the room", async () => {
  const d = Object.fromEntries([A[0], A[1], TEAM, FOX].map((e, i) => [e, device(i)])), r = rig();
  await call(r.push.save, A[0], { ...d[A[0]].sub, kinds: ["daily"] });
  for (const e of [A[1], TEAM, FOX]) await call(r.push.save, e, d[e].sub);
  const to = async (kind, room) => { r.out.length = 0; await r.push.notify([...A, TEAM, FOX], kind, room, { title: "x" }); return r.out.map((o) => o.url.at(-1)).sort().join(""); };
  assert.equal(await to("tasks", "tasks"), "12");
  assert.equal(await to("meetings", "meetings"), "1");
  people[TEAM].active = false; assert.equal(await to("tasks", "tasks"), "1"); people[TEAM].active = true;
  r.db.tables.push_devices.forEach((x) => { x.env = "preview"; }); assert.equal(await to("tasks", "tasks"), "");
  const broken = createPush({ getClient: () => { throw new Error("down"); }, owners: A, find: async () => null, log: { error() {} } });
  await broken.notify(A, "tasks", "tasks", {});
});

test("the clock: each update once, a close meeting once, and again only if it moved", async () => {
  const d = device("a"), at = "2026-12-31T08:30:00.000Z", m = { id: "m1", brand_name: "FOX", starts_at: at, status: "sent" };
  const r = rig({ tables: { tasks: [{ id: "1", status: "todo", assignees: [A[0]], due_on: "2026-12-31" }, { id: "2", status: "stuck", assignees: [A[1]] }], meetings: [m, { ...m, id: "m2", status: "cancelled" }], admin_people: [{ email: A[0], name: "יאיר" }], sessions: [] } });
  await call(r.push.save, A[0], d.sub);
  const tick = async (t) => { if (t) r.clock.now = Date.parse(t); r.out.length = 0; await r.push.tick(); return r.out.map((o) => opened(d, o.body)).map((x) => [x.title, x.body]); };
  assert.deepEqual(await tick(), [["פגישה עם FOX", "מתחילה ב-10:30. ההכנה והפרטים באדמין."], ["בוקר טוב, יאיר", "היום: פגישה עם FOX ב-10:30. משימה אחת להיום."]]);
  assert.deepEqual(await tick("2026-12-31T08:05:00Z"), []);
  m.starts_at = "2026-12-31T12:00:00.000Z";
  assert.deepEqual((await tick("2026-12-31T11:20:00Z")).map((x) => x[0]), ["פגישה עם FOX", "איך מתקדם?"]);
  assert.deepEqual((await tick("2026-12-31T17:59:00Z")).map((x) => x[0]), ["סיכום היום"]);
  assert.deepEqual(await tick("2027-01-01T01:00:00Z"), []);
});

test("the words of the three updates", () => {
  const at = { name: "יאיר", today: "2026-12-31", tasks: [], meetings: [], tried: 0 };
  assert.equal(dailyText("morning", at).body, "אין היום פגישות או משימות פתוחות.");
  assert.equal(dailyText("midday", at), null);
  assert.equal(dailyText("evening", { ...at, tried: 3, meetings: [{ date: "2027-01-01", time: "09:00", brand_name: "FOX" }], tasks: [{ status: "done", done_at: "2026-12-31T10:00:00Z" }] }).body,
    "משימה אחת הסתיימה. כל המשימות סגורות. 3 מדידות היום. מחר: פגישה עם FOX ב-09:00.");
  assert.equal(dailyText("midday", { ...at, tasks: [{ status: "stuck" }, { status: "doing", due_on: at.today }] }).body, "נשארו להיום: משימה אחת. משימה אחת בעבודה. משימה אחת נתקעה.");
  assert.deepEqual([7, 8, 10, 11, 13, 16, 19, 21, 22].map(partOf), [null, "morning", "morning", null, "midday", null, "evening", "evening", null]);
});

test("a task tells the others about it, never the one who did it, and a failure changes nothing", async () => {
  const ID = "10fc3fff-37b4-4206-89d5-b48b3a19522a", told = [], task = { id: ID, title: "סרטון", status: "todo", assignees: [], created_by: A[0], due_on: "2027-01-03" };
  const db = { from: (name) => { let row = null; const q = new Proxy({}, { get: (_, k) => k === "then" ? (ok, bad) => { if (name === "tasks" && row) Object.assign(task, row); return Promise.resolve({ data: name === "tasks" ? [{ ...task }] : row ? [{ id: ID, ...row }] : [] }).then(ok, bad); } : (v) => { if (k === "update" || k === "insert") row = v; return q; } }); return q; } };
  const t = createTaskHandlers({ getClient: () => db, adminEmails: A, log: { error() {} }, notify: async (to, kind, room, m) => { told.push([to.join(), m.title, m.body]); throw new Error("no push"); } });
  const save = async (email, body) => { told.length = 0; const res = { code: 200, set() {}, status(c) { this.code = c; return this; }, json() {} }; await t.save({ params: { id: ID }, body, adminEmail: email }, res); assert.equal(res.code, 200); return [...told]; };
  assert.deepEqual(await save(A[0], { assignees: A }), [[A[1], "משימה חדשה: סרטון", "מאת יאיר, עד 3.1."]]);
  assert.deepEqual(await save(A[0], { assignees: A }), []);
  assert.deepEqual(await save(A[1], { status: "stuck" }), [[A[0], "נתקעה: סרטון", "עודכן על ידי איתי."]]);
  assert.deepEqual(await save(A[1], { status: "stuck" }), []);
  assert.deepEqual(await save(A[1], { title: "סרטון" }), []);
});
