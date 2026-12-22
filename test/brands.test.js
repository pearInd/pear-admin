/* lib/brands.js - what the Brands screen may save, who may call it, how usage is laid out. */
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import express from "express";
import { brandFields, domainOverlaps, mountBrandRoutes, newPublicKey, usageTable } from "../lib/brands.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

test("a new brand: a name, clean domains, a pk_ key the table accepts", () => {
  assert.deepEqual(brandFields({ name: " Fox ", allowed_domains: ["https://www.fox.co.il/", "fox.co.il", "demo.myshopify.com"] }, { creating: true }),
    { fields: { name: "Fox", allowed_domains: ["fox.co.il", "demo.myshopify.com"] } });
  assert.match(newPublicKey(), /^pk_[A-Za-z0-9]{16,64}$/);
  assert.notEqual(newPublicKey(), newPublicKey());
});

test("refused: no name, a domain that would cover strangers, a bad limit, an empty change", () => {
  assert.equal(brandFields({}, { creating: true }).error, "bad_name");
  assert.deepEqual(brandFields({ allowed_domains: ["fox.co.il", "myshopify.com"] }), { error: "bad_domain", detail: "myshopify.com" });
  for (const n of [-1, 1.5, "10", 3e9]) assert.equal(brandFields({ monthly_limit: n }).error, "bad_limit");
  assert.equal(brandFields({ active: "yes" }).error, "bad_active");
  assert.equal(brandFields({ public_key: "pk_mine", id: "x" }).error, "nothing_to_change");
});

test("a change touches only what was sent; null clears the limit", () => {
  assert.deepEqual(brandFields({ active: false }), { fields: { active: false } });
  assert.deepEqual(brandFields({ monthly_limit: null }), { fields: { monthly_limit: null } });
});

test("brands sharing a domain are named on both", () => {
  const b = (id, d) => ({ id, name: id, allowed_domains: d });
  assert.deepEqual(domainOverlaps([b("A", ["fox.co.il"]), b("B", ["shop.fox.co.il"]), b("C", ["notfox.co.il"])]), { A: ["B"], B: ["A"] });
});

test("usage: 30 days, newest first, days with nothing included, older rows ignored", () => {
  const t = usageTable([{ day: "2026-12-22", kind: "realtime", count: 3 }, { day: "2026-12-22", kind: "garment_box", count: 5 },
    { day: "2026-11-23", kind: "realtime", count: 1 }, { day: "2026-11-22", kind: "realtime", count: 99 }], Date.UTC(2026, 11, 22, 20));
  assert.equal(t.days.length, 30);
  assert.deepEqual([t.days[0].day, t.days[0].total, t.days[29].day, t.total], ["2026-12-22", 8, "2026-11-23", 9]);
  assert.deepEqual(t.kinds, ["garment_box", "realtime"]);
});

const ID = "11111111-1111-4111-8111-111111111111";
async function serve(rows, guard = (_q, _s, n) => n(), error = null) {
  const writes = [];
  const q = (table) => { const o = {}; for (const k of ["select", "order", "gte", "eq"]) o[k] = () => o;
    o.update = (f) => { writes.push(f); return o; }; o.insert = (f) => { writes.push(f); return o; };
    o.single = o.maybeSingle = async () => ({ data: error ? null : { ...(rows[table] || [])[0], ...writes.at(-1) }, error });
    o.rows = async () => { if (error) throw error; return rows[table] || []; }; return o; };
  const app = express().use(express.json());
  mountBrandRoutes(app, { guards: [guard], db: { from: q }, fetchAllRows: (build) => build().rows(), now: () => Date.UTC(2026, 11, 22) });
  const srv = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
  const call = (method, path, body) => fetch(`http://127.0.0.1:${srv.address().port}/api/admin/brands${path}`, { method,
    headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) }).then(async (r) => [r.status, await r.json()]);
  return { call, writes, close: () => srv.close() };
}
const A = { id: ID, name: "Fox", public_key: "pk_old", allowed_domains: ["fox.co.il"], active: true, monthly_limit: null };

test("the routes: list with the month's total, create, change, rotate", async () => {
  const s = await serve({ brands: [A], brand_usage: [{ brand_id: ID, day: "2026-12-01", kind: "realtime", count: 4 }] });
  assert.equal((await s.call("GET", ""))[1].brands[0].month_total, 4);
  assert.equal((await s.call("POST", "", { name: "New", public_key: "pk_chosen" }))[0], 201);
  assert.match(s.writes.at(-1).public_key, /^pk_[0-9a-f]{32}$/);
  await s.call("PATCH", "/" + ID, { active: false });
  assert.deepEqual(s.writes.at(-1), { active: false });
  await s.call("POST", `/${ID}/rotate-key`);
  assert.deepEqual(Object.keys(s.writes.at(-1)), ["public_key"]);
  assert.equal((await s.call("PATCH", "/not-an-id", { active: false }))[0], 404);
  s.close();
});

test("tables not created yet: the list says so instead of failing", async () => {
  const s = await serve({}, undefined, { code: "PGRST205", message: "no table" });
  assert.deepEqual(await s.call("GET", ""), [200, { ok: true, missingTable: true, brands: [] }]);
  assert.deepEqual(await s.call("POST", "", { name: "x" }), [503, { ok: false, error: "missing_table" }]);
  s.close();
});

test("every route sits behind the guards, and server.js passes the super-admin one", async () => {
  const s = await serve({ brands: [A] }, (_q, r) => r.status(403).json({ ok: false }));
  for (const [m, p] of [["GET", ""], ["POST", ""], ["PATCH", "/" + ID], ["POST", `/${ID}/rotate-key`], ["GET", `/${ID}/usage`]]) {
    assert.equal((await s.call(m, p, m === "GET" ? undefined : { name: "x" }))[0], 403, m + p);
  }
  assert.equal(s.writes.length, 0);
  s.close();
  assert.match(read("../server.js"), /mountBrandRoutes\(app, \{\s*guards: \[requireAdminAuth, requireSuperAdmin\]/);
});

test("lockstep: Pear's copy of brand-domains.js is byte-identical", { skip: !existsSync(new URL("../../Pear/lib/brand-domains.js", import.meta.url)) }, () => {
  assert.equal(read("../lib/brand-domains.js"), read("../../Pear/lib/brand-domains.js"));
});
