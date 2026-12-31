import { test } from "node:test";
import assert from "node:assert/strict";
import { buildInsights } from "../lib/insights.js";

const NOW = Date.parse("2026-12-31T08:00:00Z");
const s = (user_id, created_at, more = {}) => ({ user_id, created_at, size: "M", garment_name: "טי", gender: null, ...more });
const base = {
  sessions: [
    s("a", "2026-12-31T07:00:00Z", { size: "l" }), s("a", "2026-12-30T22:30:00Z"),   // 00:30 in Israel: today
    s("b", "2026-12-25T10:00:00Z", { gender: "female" }), s(null, "2026-12-24T21:59:00Z"),   // 23:59 on the 24th: the week before
    s("b", "2026-12-10T10:00:00Z"), s("c", "2026-10-01T10:00:00Z")],
  users: [{ id: "a", gender: "male" }, { id: "b", gender: null }, { id: "c", gender: null }],
  carts: [{ created_at: "2026-12-30T10:00:00Z" }, { created_at: "2026-11-01T10:00:00Z" }],
  brands: [{ id: "1", name: "FOX" }, { id: "2", name: "demo" }],
  usage: [{ brand_id: "2", day: "2026-12-22", count: 50 }, { brand_id: "1", day: "2026-12-30", count: 3 }, { brand_id: "1", day: "2026-12-29", count: "4" }],
};

test("a week: Israeli days, distinct people, new ones, and the week before", () => {
  const { today, periods: { 7: w } } = buildInsights(base, NOW);
  assert.deepEqual([today, w.sessions, w.before, w.people, w.fresh, w.again, w.carts], [2, 3, 1, 2, 1, 1, 1]);
  assert.deepEqual(w.gender, { male: 1, female: 1, unknown: 0 });
  assert.deepEqual(w.keys, [{ name: "FOX", n: 7 }, { name: "demo", n: 0 }]);
  assert.deepEqual([w.series.length, w.series[0], w.series[6]], [7, { at: "2026-12-25", n: 1 }, { at: "2026-12-31", n: 2 }]);
});

test("everything: months from the first one, anonymous rows are measurements and not people", () => {
  const { keysSince, periods: { all } } = buildInsights(base, NOW);
  assert.deepEqual([all.sessions, all.people, all.anonymous, all.before, all.fresh, keysSince], [6, 3, 1, null, null, "2026-12-22"]);
  assert.deepEqual(all.series, [{ at: "2026-10", n: 1 }, { at: "2026-11", n: 0 }, { at: "2026-12", n: 5 }]);
  assert.deepEqual([all.keys[0].name, all.gender.unknown, all.sizes[0]], ["demo", 1, { name: "M", n: 5 }]);
});

test("nothing yet, and missing tables: no numbers are made up", () => {
  const { periods: { 30: m, all } } = buildInsights({ sessions: [], users: [], carts: null, brands: [], usage: null }, NOW);
  assert.deepEqual([m.sessions, m.people, m.carts, m.keys, m.series.length, all.series], [0, 0, null, null, 30, [{ at: "2026-12", n: 0 }]]);
});
