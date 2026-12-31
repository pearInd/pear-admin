/* =============================================================================
   The analytics numbers on the home page (GET /api/admin/home/insights)
   -----------------------------------------------------------------------------
   sessions     one row = one measurement. A person is a distinct user_id; a row without
                one is counted as a measurement and never as a person.
   gender       of the people, not of the measurements: the latest gender they gave.
   keys         brand_usage: what the brand keys were charged for. It starts only on the day the
                keys went live (`keysSince`), so it is not the same count as the sessions.
   Pure over plain rows, for 7 days, 30 days and everything at once: switching period
   on the page needs no request.
   ============================================================================= */
import { genderKey } from "./distributions.js";

const DAY = 86_400_000, MONTHS = 12;
const dayFmt = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" });
const dayOf = (ms) => dayFmt.format(ms);
/** `days` calendar days ending today, oldest first. Stepped in UTC, so a clock change skips none. */
const lastDays = (now, days) => {
  const end = Date.parse(dayOf(now) + "T00:00:00Z");
  return Array.from({ length: days }, (_, i) => new Date(end - (days - 1 - i) * DAY).toISOString().slice(0, 10));
};
const top = (values, limit) => {
  const by = new Map();
  for (const v of values) if (v) by.set(v, (by.get(v) || 0) + 1);
  return [...by].map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)).slice(0, limit);
};

export function buildInsights({ sessions, users, carts, brands, usage }, now) {
  const rows = sessions.map((s) => ({ ...s, day: dayOf(Date.parse(s.created_at)) })).sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
  const adds = carts?.map((c) => dayOf(Date.parse(c.created_at)));
  const gender = new Map(users.map((u) => [u.id, u.gender])), first = new Map();
  for (const s of rows) {
    if (!s.user_id) continue;
    if (!first.has(s.user_id)) first.set(s.user_id, s.day);
    if (!gender.get(s.user_id) && s.gender) gender.set(s.user_id, s.gender);
  }
  const keysSince = usage?.reduce((min, u) => (!min || u.day < min ? u.day : min), "") || null;

  function period(days) {
    const span = days && lastDays(now, days), from = span ? span[0] : "";
    const mine = rows.filter((s) => s.day >= from), people = new Map();
    for (const s of mine) if (s.user_id) people.set(s.user_id, (people.get(s.user_id) || 0) + 1);
    const split = { male: 0, female: 0, unknown: 0 };
    for (const id of people.keys()) split[genderKey(gender.get(id))] += 1;

    const at = days ? (s) => s.day : (s) => s.day.slice(0, 7);
    let slots = span;
    if (!days) {
      slots = [];
      let [y, m] = dayOf(now).split("-").map(Number);
      const start = (rows[0]?.day || dayOf(now)).slice(0, 7);
      for (let k; slots.length < MONTHS && (k = `${y}-${String(m).padStart(2, "0")}`) >= start; m === 1 ? (y--, m = 12) : m--) slots.unshift(k);
    }
    const per = new Map(slots.map((k) => [k, 0]));
    for (const s of mine) if (per.has(at(s))) per.set(at(s), per.get(at(s)) + 1);

    const used = new Map();
    for (const u of usage || []) if (u.day >= from) used.set(u.brand_id, (used.get(u.brand_id) || 0) + Number(u.count || 0));
    const past = days ? lastDays(now, days * 2)[0] : "";
    return {
      sessions: mine.length,
      before: days ? rows.filter((s) => s.day >= past && s.day < from).length : null,
      people: people.size,
      anonymous: mine.filter((s) => !s.user_id).length,
      fresh: days ? [...people.keys()].filter((id) => first.get(id) >= from).length : null,
      again: [...people.values()].filter((n) => n > 1).length,
      gender: split,
      sizes: top(mine.map((s) => String(s.size || "").trim().toUpperCase()), 1),
      garments: top(mine.map((s) => String(s.garment_name || "").trim()), 3),
      carts: adds ? adds.filter((d) => d >= from).length : null,
      keys: usage && brands ? brands.map((b) => ({ name: b.name, n: used.get(b.id) || 0 })).sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)) : null,
      series: slots.map((k) => ({ at: k, n: per.get(k) })),
    };
  }
  return { today: rows.filter((s) => s.day === dayOf(now)).length, keysSince, periods: { 7: period(7), 30: period(30), all: period(0) } };
}
