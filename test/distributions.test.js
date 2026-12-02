import test from "node:test";
import assert from "node:assert/strict";
import { histogram, sizeCounts, buildDistributions, genderKey, dailySeries, topGarments, scatterPoints } from "../lib/distributions.js";

test("gender: only male/female are kept, everything else is unknown", () => {
  assert.equal(genderKey("male"), "male");
  assert.equal(genderKey("female"), "female");
  assert.equal(genderKey(null), "unknown");
  assert.equal(genderKey("other"), "unknown");
});

test("histogram bins by step, splits by gender, and has no gaps", () => {
  const h = histogram(
    [
      { height: 162, gender: "female" },
      { height: 164, gender: "female" },
      { height: 178, gender: "male" },
      { height: 181, gender: null },
    ],
    "height", 5,
  );
  assert.deepEqual(h.bins.map((b) => b.label), ["160-164", "165-169", "170-174", "175-179", "180-184"]);
  assert.equal(h.bins[0].female, 2);
  assert.equal(h.bins[1].female + h.bins[1].male, 0);
  assert.equal(h.bins[3].male, 1);
  assert.equal(h.bins[4].unknown, 1);
});

test("histogram ignores missing / non-numeric values and handles empty input", () => {
  assert.deepEqual(histogram([], "weight", 5), { step: 5, bins: [] });
  assert.deepEqual(histogram([{ weight: null }, { weight: "x" }, { weight: 0 }], "weight", 5).bins, []);
});

test("sizeCounts sorts on the size scale and splits by gender", () => {
  const c = sizeCounts([
    { size: "l", gender: "male" }, { size: "S", gender: "female" },
    { size: "S", gender: "female" }, { size: "M" }, { size: "" },
  ]);
  assert.deepEqual(c.map((x) => x.size), ["S", "M", "L"]);
  assert.equal(c[0].female, 2);
  assert.equal(c[1].unknown, 1);
  assert.equal(c[2].male, 1);
});

test("buildDistributions totals genders across users", () => {
  const d = buildDistributions({
    users: [{ height: 170, weight: 60, gender: "female" }, { height: 180, weight: 80, gender: "male" }, { height: 175, weight: 70 }],
    sessions: [{ size: "M", gender: "male" }],
  });
  assert.deepEqual(d.genders, { male: 1, female: 1, unknown: 1 });
  assert.equal(d.users, 3);
  assert.equal(d.sizes.length, 1);
});

test("dailySeries is zero-filled, ordered, and ignores rows outside the window", () => {
  const now = new Date("2026-12-02T12:00:00Z");
  const d = dailySeries([
    { created_at: "2026-12-02T08:00:00Z", gender: "female" },
    { created_at: "2026-12-02T09:00:00Z", gender: "male" },
    { created_at: "2026-12-01T09:00:00Z" },
    { created_at: "2026-01-01T09:00:00Z", gender: "male" },
    { created_at: "garbage" },
  ], 3, now);
  assert.deepEqual(d.map((x) => x.date), ["2026-11-30", "2026-12-01", "2026-12-02"]);
  assert.equal(d[0].male + d[0].female + d[0].unknown, 0);
  assert.equal(d[1].unknown, 1);
  assert.equal(d[2].female, 1);
  assert.equal(d[2].male, 1);
});

test("topGarments ranks by sessions, splits by gender and skips blank names", () => {
  const g = topGarments([
    { garment_name: "Tee", gender: "male" }, { garment_name: "Tee", gender: "female" },
    { garment_name: "Dress", gender: "female" }, { garment_name: "" }, {},
  ], 5);
  assert.deepEqual(g.map((x) => [x.name, x.total]), [["Tee", 2], ["Dress", 1]]);
  assert.equal(g[0].male, 1);
});

test("scatterPoints keeps only users with both measurements", () => {
  const p = scatterPoints([{ height: 170, weight: 60, gender: "female" }, { height: 170 }, { weight: 60 }, { height: "x", weight: 1 }]);
  assert.deepEqual(p, [{ h: 170, w: 60, g: "female" }]);
});
