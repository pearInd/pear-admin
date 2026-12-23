/* Brand store link and the store's measurement stats (lib/brands.js). */
import test from "node:test";
import assert from "node:assert/strict";
import { cleanStore, sessionStats, BrandInputError } from "../lib/brands.js";

const NOW = Date.parse("2026-12-22T21:00:00Z");

test("cleanStore: empty means not linked, long names are refused", () => {
  assert.equal(cleanStore(""), null);
  assert.equal(cleanStore("   "), null);
  assert.equal(cleanStore(undefined), null);
  assert.equal(cleanStore("  FOX  "), "FOX");
  assert.throws(() => cleanStore("x".repeat(81)), BrandInputError);
});

test("sessionStats: counts sessions, distinct shoppers and sessions per shopper", () => {
  const rows = [
    { user_id: "u1", created_at: "2026-12-22T10:00:00Z" },
    { user_id: "u1", created_at: "2026-12-22T11:00:00Z" },
    { user_id: "u2", created_at: "2026-12-21T09:00:00Z" },
    { user_id: null, created_at: "2026-12-20T09:00:00Z" },
  ];
  const s = sessionStats(rows, NOW);
  assert.equal(s.sessions, 4);
  assert.equal(s.users, 2);           // the anonymous session is not a shopper
  assert.equal(s.per_user, 2);
  assert.equal(s.days.length, 30);
  assert.equal(s.days[0].day, "2026-12-22");
  assert.equal(s.days[0].sessions, 2);
  assert.equal(s.days[1].sessions, 1);
  assert.equal(s.truncated, false);
});

test("sessionStats: no shoppers gives no per-shopper figure, rows outside the window are not counted", () => {
  const s = sessionStats([{ user_id: null, created_at: "2026-01-01T00:00:00Z" }], NOW, true);
  assert.equal(s.sessions, 0);
  assert.equal(s.users, 0);
  assert.equal(s.per_user, null);
  assert.equal(s.truncated, true);
});
