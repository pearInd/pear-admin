/* Brands: what a super-admin can save, and what the handlers do with it.
   The database is a small in-memory stand-in for the REST client. */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cleanDomains, cleanLimit, cleanName, newPublicKey, normalizeDomain, usageByDay, createBrandHandlers, BrandInputError } from "../lib/brands.js";

const NOW = Date.parse("2026-12-22T21:00:00Z");
const ID = "11111111-1111-4111-8111-111111111111";

function fakeDb(tables, fail) {
  return { from(name) {
    let rows = tables[name], op = null, patch;
    const q = {
      select: () => q, order: (k, o) => { if (o?.ascending === false) rows = [...rows].sort((a, b) => (a[k] < b[k] ? 1 : -1)); return q; },
      eq: (k, v) => { rows = rows.filter((r) => r[k] === v); return q; },
      gte: (k, v) => { rows = rows.filter((r) => r[k] >= v); return q; },
      in: (k, v) => { rows = rows.filter((r) => v.includes(r[k])); return q; },
      range: (a, b) => { rows = rows.slice(a, b + 1); return q; },
      insert: (row) => { op = "insert"; patch = row; return q; },
      update: (p) => { op = "update"; patch = p; return q; },
      delete: () => { op = "delete"; return q; },
      then: (ok, bad) => {
        if (fail) return Promise.resolve({ data: null, error: fail }).then(ok, bad);
        if (op === "insert") { const r = { id: ID, active: true, ...patch }; tables[name].push(r); rows = [r]; }
        if (op === "update") rows.forEach((r) => Object.assign(r, patch));
        if (op === "delete") tables[name] = tables[name].filter((r) => !rows.includes(r));
        return Promise.resolve({ data: rows.map((r) => ({ ...r })), error: null }).then(ok, bad);
      },
    };
    return q;
  } };
}
async function call(handler, req = {}) {
  const res = { code: 200, set() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; } };
  await handler({ params: {}, body: {}, query: {}, adminEmail: "a@x", ...req }, res);
  return res;
}
const quiet = { log() {}, error() {} };
const make = (tables, fail) => { const db = fakeDb(tables, fail); return createBrandHandlers({ getClient: () => db, now: () => NOW, log: quiet }); };

test("domains: a pasted address becomes a host, repeats collapse", () => {
  assert.deepEqual(cleanDomains(["https://www.Fox.co.il/products/x?a=1", "fox.co.il", " ", "*.shop.example.com"]), ["fox.co.il", "shop.example.com"]);
  assert.equal(normalizeDomain("not a domain"), "");
});
test("domains: junk and hosts shared by many shops are refused; a shop's own address there is fine", () => {
  for (const bad of ["fox", "myshopify.com", "https://vercel.app", "co.il", "javascript:alert(1)"]) {
    assert.throws(() => cleanDomains([bad]), BrandInputError, bad);
  }
  assert.deepEqual(cleanDomains(["fox.myshopify.com"]), ["fox.myshopify.com"]);
});
test("limit and name", () => {
  assert.equal(cleanLimit(""), null); assert.equal(cleanLimit(null), null);
  assert.equal(cleanLimit("500"), 500); assert.equal(cleanLimit(0), 0);
  for (const bad of ["1.5", -1, "abc"]) assert.throws(() => cleanLimit(bad), BrandInputError);
  assert.throws(() => cleanName("  "), BrandInputError);
});
test("keys are pk_ and never repeat", () => {
  assert.match(newPublicKey(), /^pk_[0-9a-f]{32}$/);
  assert.notEqual(newPublicKey(), newPublicKey());
});
test("usage: 30 days, newest first, empty days kept", () => {
  const d = usageByDay([{ day: "2026-12-22", kind: "live_session", count: 3 }, { day: "2026-10-01", kind: "live_session", count: 9 }], NOW);
  assert.equal(d.length, 30);
  assert.deepEqual(d[0], { day: "2026-12-22", kinds: { live_session: 3 } });
  assert.equal(d[29].day, "2026-11-23");
  assert.equal(d.reduce((n, x) => n + (x.kinds.live_session || 0), 0), 3);
});
test("create, edit, rotate: the key is made here and cannot be set by the caller", async () => {
  const t = { brands: [], brand_usage: [] }, h = make(t);
  const made = await call(h.create, { body: { name: "FOX", allowed_domains: ["https://fox.co.il"], public_key: "pk_mine" } });
  assert.equal(made.code, 201);
  const key = t.brands[0].public_key;
  assert.equal(made.body.brand.key_hint, key.slice(0, 7));
  assert.match(key, /^pk_[0-9a-f]{32}$/);
  const upd = await call(h.update, { params: { id: ID }, body: { active: false, monthly_limit: 10, public_key: "pk_mine" } });
  assert.equal(upd.body.brand.active, false); assert.equal(upd.body.brand.monthly_limit, 10); assert.equal(t.brands[0].public_key, key);
  assert.deepEqual(upd.body.brand.allowed_domains, ["fox.co.il"]);
  const rot = await call(h.rotate, { params: { id: ID } });
  assert.notEqual(t.brands[0].public_key, key);
  assert.equal((await call(h.reveal, { params: { id: ID } })).body.public_key, t.brands[0].public_key);
  for (const r of [made, upd, rot, await call(h.list)]) assert.doesNotMatch(JSON.stringify(r.body), /pk_[0-9a-f]{5}|public_key/, "no answer but reveal carries the key");
  assert.equal((await call(h.update, { params: { id: ID.replace(/1/g, "2") }, body: { active: true } })).code, 404);
  assert.equal((await call(h.update, { params: { id: "x" }, body: { active: true } })).code, 400);
  assert.equal((await call(h.create, { body: { name: "A", allowed_domains: ["co.il"] } })).code, 400);
});
test("the list carries this month's try-ons, past 1000 rows, and not the classifier calls", async () => {
  const usage = Array.from({ length: 1500 }, () => ({ brand_id: ID, day: "2026-12-02", kind: "live_session", count: 1 }));
  usage.push({ brand_id: ID, day: "2026-12-02", kind: "classify_images", count: 99 }, { brand_id: ID, day: "2026-11-30", kind: "live_session", count: 50 });
  const r = await call(make({ brands: [{ id: ID, name: "FOX" }], brand_usage: usage }).list);
  assert.equal(r.body.brands[0].month_tryons, 1500);
  assert.equal(r.body.brands[0].last_used, "2026-12-02");
});
test("tables not created yet: a clear answer, not a crash", async () => {
  const r = await call(make({ brands: [], brand_usage: [] }, { code: "PGRST205", message: "no table" }).list);
  assert.equal(r.code, 503); assert.equal(r.body.missingTable, true);
});
test("every brands route is super-admin only", () => {
  const src = readFileSync(new URL("../server.js", import.meta.url), "utf8");
  const routes = src.match(/app\.\w+\("\/api\/admin\/brands[^\n]*/g);
  assert.equal(routes.length, 9);
  assert.match(routes.find((r) => r.includes("/:id/key\"")), /secondFactor\.confirm, brandAdmin\.reveal\)/);
  assert.equal(src.split("brandAdmin.reveal").length, 2);
  for (const r of routes) assert.match(r, /requireAdminAuth, requireSuperAdmin, brandsReady, /);
});
test("the shopper routes that cost money are closed here, ahead of their old handlers", () => {
  const src = readFileSync(new URL("../server.js", import.meta.url), "utf8");
  const gate = src.indexOf('app.all(["/api/realtime-token", "/api/tryon", "/api/classify-images"]');
  assert.ok(gate > 0);
  for (const r of ['mountTokenRoute("/api/realtime-token")', 'mountTokenRoute("/api/tryon")', 'app.post("/api/classify-images"'])
    assert.ok(src.indexOf(r) > gate, r);
});

test("delete: only with the brand's exact name, and only that brand", async () => {
  const tables = { brands: [{ id: ID, name: "Demo" }, { id: "22222222-2222-4222-8222-222222222222", name: "FOX" }], brand_usage: [] };
  const h = make(tables);
  for (const confirm of [undefined, "", "demo"]) {
    assert.equal((await call(h.remove, { params: { id: ID }, body: { confirm } })).code, 400);
  }
  assert.equal(tables.brands.length, 2);
  assert.equal((await call(h.remove, { params: { id: ID }, body: { confirm: " Demo " } })).code, 200);
  assert.deepEqual(tables.brands.map((b) => b.name), ["FOX"]);
  assert.equal((await call(h.remove, { params: { id: ID }, body: { confirm: "Demo" } })).code, 404);
});
