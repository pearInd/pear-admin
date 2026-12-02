/* =============================================================================
   PEAR · Measurement distributions - height / weight / size, split by gender.
   -----------------------------------------------------------------------------
   Replaces the old single "average height / average weight" numbers, which hide
   the shape of the shopper base. Output is histogram bins (one count per gender
   per bin) so the admin can draw men and women side by side.

   Gender is optional (users.gender / sessions.gender, supabase_setup_v10.sql):
   'male' | 'female'; anything else is counted as 'unknown' so old rows and
   shoppers who skipped the question still show up instead of vanishing.

   Pure functions over plain rows, so the test needs no Express and no Supabase.
   ============================================================================= */

import { sortSizes } from "./size-hesitation.js";

export const GENDERS = ["male", "female", "unknown"];

export function genderKey(g) {
  return g === "male" || g === "female" ? g : "unknown";
}

const zero = () => ({ male: 0, female: 0, unknown: 0 });

/* Histogram of one numeric field. Bins are [from, from + step - 1]; every bin
   between the lowest and the highest value is emitted (empty ones as zeros) so
   the chart axis has no gaps. */
export function histogram(rows, field, step) {
  const vals = rows
    .map((r) => ({ v: Number(r[field]), g: genderKey(r.gender) }))
    .filter((x) => Number.isFinite(x.v) && x.v > 0);
  if (!vals.length) return { step, bins: [] };

  const lo = Math.floor(Math.min(...vals.map((x) => x.v)) / step) * step;
  const hi = Math.floor(Math.max(...vals.map((x) => x.v)) / step) * step;
  const bins = [];
  for (let from = lo; from <= hi; from += step) {
    bins.push({ from, to: from + step - 1, label: `${from}-${from + step - 1}`, ...zero() });
  }
  for (const { v, g } of vals) bins[(Math.floor(v / step) * step - lo) / step][g] += 1;
  return { step, bins };
}

/* Sessions per recommended size, split by gender, on the natural size order. */
export function sizeCounts(sessions) {
  const by = new Map();
  for (const s of sessions) {
    const size = String(s.size || "").trim().toUpperCase();
    if (!size) continue;
    if (!by.has(size)) by.set(size, zero());
    by.get(size)[genderKey(s.gender)] += 1;
  }
  return sortSizes([...by.keys()]).map((size) => ({ size, ...by.get(size) }));
}

export function buildDistributions({ users = [], sessions = [], heightStep = 5, weightStep = 5 } = {}) {
  const genders = zero();
  for (const u of users) genders[genderKey(u.gender)] += 1;
  return {
    users: users.length,
    sessions: sessions.length,
    genders,
    height: histogram(users, "height", heightStep),
    weight: histogram(users, "weight", weightStep),
    sizes: sizeCounts(sessions),
  };
}
