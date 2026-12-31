import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanPerson, createPeople, mayOpen } from "../lib/people.js";

const OWN = ["yair@pear.test", "itai@pear.test"], FOX = "10fc3fff-37b4-4206-89d5-b48b3a19522a";
const brand = { email: " Dana@Fox.test ", name: "דנה", kind: "brand", brand_id: FOX, access: ["tasks", "meetings"] };

test("a person is checked, a brand's person gets no room, and nobody is made an owner", () => {
  assert.deepEqual(cleanPerson(brand, OWN), { email: "dana@fox.test", name: "דנה", role: null, kind: "brand", brand_id: FOX, access: [], active: true });
  assert.deepEqual(cleanPerson({ ...brand, kind: "team", access: ["tasks", "brands", "people"] }, OWN).access, ["tasks"]);
  for (const bad of [{ email: "Yair@pear.test" }, { email: "a b@c.d" }, { email: "a@b.c,d@e.f" }, { name: " " }, { kind: "owner" }, { kind: undefined }, { brand_id: "FOX" }, { kind: "team", access: ["people"] }, { kind: "team", access: "tasks" }])
    assert.throws(() => cleanPerson({ ...brand, ...bad }, OWN), JSON.stringify(bad));
});

test("rooms: an owner has all, a teammate the ticked ones, a brand's person none", () => {
  assert.ok(mayOpen({}, "tasks"));
  const mate = { person: { kind: "team", access: ["tasks"] } };
  assert.deepEqual(["tasks", "meetings", "analytics", "people"].map((r) => mayOpen(mate, r)), [true, false, false, false]);
  assert.equal(mayOpen({ person: { kind: "brand", access: ["tasks"] } }, "tasks"), false);
});

function world(tables) {
  const w = { t: Date.parse("2026-12-31T08:00:00Z"), mails: [], tables: { admin_signins: [], ...tables } };
  const from = (name) => {
    const calls = [], q = new Proxy({}, { get: (_, k) => k === "then" ? (ok, bad) => Promise.resolve().then(() => {
      const rows = w.tables[name]; if (!rows) return { error: { code: "PGRST205", message: "none" } };
      if (rows === "down") return { error: { message: "down" } };
      const ins = calls.find((c) => c[0] === "insert"); if (ins) { rows.push(ins[1]); return { data: [ins[1]] }; }
      return { data: rows.filter((r) => calls.every(([m, c, v]) => m === "eq" ? r[c] === v : m === "gte" ? r[c] >= v : true)) };
    }).then(ok, bad) : (...a) => { calls.push([k, ...a]); return q; } });
    return q;
  };
  w.p = createPeople({ getClient: () => ({ from }), owners: OWN, now: () => w.t, log: { error() {} }, async sendMail(to, subject, lines) { if (w.down) throw new Error("down"); w.mails.push({ to, subject, text: lines.join(" ") }); } });
  return w;
}
const row = (o) => ({ email: "dana@fox.test", name: "דנה", kind: "brand", brand_id: FOX, access: [], active: true, ...o });

test("access: the store comes from the brand; paused, deleted brand or unreadable list opens nothing", async () => {
  const brands = [{ id: FOX, name: "Fox", store_name: "FOX" }];
  assert.deepEqual(await world({ people: [row()], brands }).p.find("Dana@fox.test"), { email: "dana@fox.test", name: "דנה", kind: "brand", access: [], store: "FOX", active: true });
  assert.equal((await world({ people: [row({ active: false })], brands }).p.find("dana@fox.test")).active, false);
  const gone = await world({ people: [row()], brands: [] }).p.find("dana@fox.test"); assert.deepEqual([gone.active, gone.store], [false, null]);
  assert.equal(await world({ people: [], brands }).p.find("x@y.z"), null);
  assert.equal(await world({}).p.find("x@y.z"), null);
  await assert.rejects(world({ people: "down" }).p.find("x@y.z"));
  await assert.rejects(world({ people: [row()], brands: "down" }).p.find("dana@fox.test"));
  assert.deepEqual((await world({ people: [row({ kind: "team", access: ["tasks", "people"] })] }).p.find("dana@fox.test")).access, ["tasks"]);
});

test("mail: every sign-in of someone else, an owner only from a new device, a failed mail blocks nobody", async () => {
  const w = world({}), dana = { adminEmail: "dana@fox.test", person: { name: "דנה", kind: "brand", store: "FOX" }, headers: {} };
  await w.p.entered(dana); assert.deepEqual(w.mails.map((m) => m.to), OWN); assert.match(w.mails[0].text, /dana@fox\.test.*רק הנתונים של FOX/);
  assert.deepEqual(w.tables.admin_signins.map((r) => [r.email, r.result]), [["dana@fox.test", "entered"]]);
  w.mails.length = 0;
  await w.p.entered({ adminEmail: OWN[0], headers: {} }); assert.equal(w.mails.length, 0);
  await w.p.entered({ adminEmail: OWN[0], headers: {} }, { newDevice: true }); assert.deepEqual(w.mails.map((m) => m.to), [OWN[1]]);
  w.down = true; await w.p.entered(dana);
});

test("mail: a blocked sign-in once a day for an address, ten a day in all", async () => {
  const w = world({}), req = { headers: {} };
  await Promise.all([1, 2, 3].map(() => w.p.blocked(req, "a@x.y"))); assert.equal(w.mails.length, 2);
  for (let i = 0; i < 20; i += 1) await w.p.blocked(req, `b${i}@x.y`);
  assert.equal(w.mails.length, 20);
  w.t += 25 * 3600_000; await w.p.blocked(req, "a@x.y"); assert.equal(w.mails.length, 22);
});
