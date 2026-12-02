/* =============================================================================
   PEAR · Admin charts - the "Analytics" room.
   -----------------------------------------------------------------------------
   Dependency-free SVG / CSS charts. Every builder is a pure function that returns
   an HTML string; PearCharts.render(root, data) assembles the whole room.

   data = {
     dist: GET /api/admin/stats/distributions   (lib/distributions.js)
     hes:  GET /api/admin/size-hesitation       (lib/size-hesitation.js)  optional
   }
   Colours follow platform.pear-ai.io: women pear green, men onyx, not-stated sand.
   ============================================================================= */
(function (global) {
  "use strict";

  const COLORS = { female: "#9BB53A", male: "#0D0D0D", unknown: "#CFC9B8" };
  const NAMES  = { female: "נשים", male: "גברים", unknown: "לא צוין" };
  const KEYS   = ["female", "male", "unknown"];
  const INK    = "rgba(13,13,13,.55)";
  const GRID   = "rgba(13,13,13,.08)";

  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const num = (n) => Number(n || 0).toLocaleString("en-US");
  const sum = (o) => KEYS.reduce((a, k) => a + (o[k] || 0), 0);

  /* Round a maximum up to a multiple of 4 so four gridlines land on whole numbers. */
  function axisMax(v) { return Math.max(4, Math.ceil(v / 4) * 4); }

  /* Only draw "not stated" when somebody is in it, so the chart stays two-sided
     once everyone answers the gender question. */
  function activeSeries(items) {
    return KEYS.filter((k) => k !== "unknown" || items.some((i) => (i[k] || 0) > 0));
  }

  const legend = (keys) => `<div class="ch-legend">${keys.map((k) =>
    `<span><i style="background:${COLORS[k]}"></i>${NAMES[k]}</span>`).join("")}</div>`;

  const empty = (msg = "אין עדיין נתונים") => `<div class="ch-empty">${esc(msg)}</div>`;

  function card(title, caption, body, extra = "", cls = "") {
    return `<section class="ch-card ${cls}"><header class="ch-card__head">` +
      `<div><h3>${esc(title)}</h3>${caption ? `<p>${esc(caption)}</p>` : ""}</div>${extra}</header>${body}</section>`;
  }

  /* ── HTML plot frame ───────────────────────────────────────────────────────
     Charts are laid out in HTML/CSS with percentage geometry instead of a scaled
     SVG viewBox. A viewBox scales its text with the card, so axis numbers grew and
     shrank as the window resized; here every label is real text at a fixed size
     and only the bars stretch. Numbers use tabular figures so they never jitter. */
  function plot(max, columnsHTML, labels, opts = {}) {
    let ticks = "";
    for (let i = 4; i >= 0; i--) {
      ticks += `<div class="ch-tick" style="bottom:${i * 25}%"><span>${num((max * i) / 4)}</span></div>`;
    }
    const n = labels.length;
    const every = Math.max(1, Math.ceil(n / (opts.maxLabels || 12)));
    const xs = labels.map((l, i) =>
      `<span class="ch-xl"${i % every ? ' data-hide="1"' : ""}>${esc(l)}</span>`).join("");
    return `<div class="ch-plot" dir="ltr"><div class="ch-yaxis">${ticks}</div>` +
      `<div class="ch-area"><div class="ch-cols" style="--n:${n}">${columnsHTML}</div></div>` +
      `<div class="ch-xaxis" style="--n:${n}">${xs}</div></div>`;
  }

  const tip = (title, rows) =>
    `<div class="ch-tip"><b>${esc(title)}</b>${rows.map(([k, v]) =>
      `<span><i style="background:${COLORS[k]}"></i>${NAMES[k]}<em>${num(v)}</em></span>`).join("")}</div>`;

  /* ── grouped bars: one column per bucket, one bar per gender ──────────────── */
  function groupedBars(items, labelOf) {
    if (!items.length) return empty();
    const keys = activeSeries(items);
    const max = axisMax(Math.max(1, ...items.flatMap((i) => keys.map((k) => i[k] || 0))));
    const cols = items.map((it, i) => {
      const bars = keys.map((k) => {
        const v = it[k] || 0;
        return `<span class="ch-b" style="height:${(v / max) * 100}%;background:${COLORS[k]};animation-delay:${Math.min(i * 20, 400)}ms"></span>`;
      }).join("");
      return `<div class="ch-col ch-col--group">${bars}${tip(labelOf(it), keys.map((k) => [k, it[k] || 0]))}</div>`;
    }).join("");
    return legend(keys) + plot(max, cols, items.map(labelOf));
  }

  /* ── stacked columns (sessions per day) ───────────────────────────────────── */
  function stackedBars(items, labelOf) {
    if (!items.length || !items.some((i) => sum(i) > 0)) return empty("אין עדיין סשנים בחודש האחרון");
    const keys = activeSeries(items);
    const max = axisMax(Math.max(1, ...items.map(sum)));
    const cols = items.map((it, i) => {
      const segs = keys.map((k) => {
        const v = it[k] || 0;
        return v ? `<span class="ch-s" style="height:${(v / max) * 100}%;background:${COLORS[k]}"></span>` : "";
      }).join("");
      return `<div class="ch-col ch-col--stack" style="animation-delay:${Math.min(i * 14, 420)}ms">` +
        `<div class="ch-stack">${segs}</div>${tip(labelOf(it) + " · " + num(sum(it)), keys.map((k) => [k, it[k] || 0]))}</div>`;
    }).join("");
    return legend(keys) + plot(max, cols, items.map(labelOf), { maxLabels: 10 });
  }

  /* ── donut: gender split of all customers ─────────────────────────────────── */
  function donut(genders) {
    const total = sum(genders);
    if (!total) return empty("אין עדיין לקוחות");
    const R = 70, C = 2 * Math.PI * R;
    let off = 0, segs = "";
    KEYS.forEach((k) => {
      const v = genders[k] || 0;
      if (!v) return;
      const len = (v / total) * C, gap = Math.min(3, len * 0.2);
      segs += `<circle class="ch-seg" cx="100" cy="100" r="${R}" fill="none" stroke="${COLORS[k]}" stroke-width="26" ` +
        `stroke-dasharray="${Math.max(0, len - gap)} ${C - Math.max(0, len - gap)}" stroke-dashoffset="${-off}" ` +
        `transform="rotate(-90 100 100)"><title>${NAMES[k]}: ${v}</title></circle>`;
      off += len;
    });
    const rows = KEYS.map((k) => {
      const v = genders[k] || 0;
      return `<li><i style="background:${COLORS[k]}"></i><span>${NAMES[k]}</span>` +
        `<b>${num(v)}</b><em>${Math.round((v / total) * 100)}%</em></li>`;
    }).join("");
    return `<div class="ch-donut"><svg viewBox="0 0 200 200" width="200" height="200" role="img">${segs}` +
      `<text x="100" y="100" text-anchor="middle" class="ch-donut__num">${num(total)}</text>` +
      `<text x="100" y="122" text-anchor="middle" class="ch-donut__cap">לקוחות</text></svg><ul>${rows}</ul></div>`;
  }

  /* ── scatter: height x weight, one dot per customer (HTML, % positioned) ─── */
  function scatter(points) {
    if (!points || !points.length) return empty("אין עדיין מדידות");
    const hs = points.map((p) => p.h), ws = points.map((p) => p.w);
    const x0 = Math.floor((Math.min(...hs) - 2) / 10) * 10, x1 = Math.ceil((Math.max(...hs) + 2) / 10) * 10;
    const y0 = Math.floor((Math.min(...ws) - 2) / 10) * 10, y1 = Math.ceil((Math.max(...ws) + 2) / 10) * 10;
    const px = (v) => ((v - x0) / (x1 - x0 || 1)) * 100;
    const py = (v) => ((v - y0) / (y1 - y0 || 1)) * 100;
    let yt = "", xt = "";
    for (let v = y0; v <= y1; v += 10) yt += `<div class="ch-tick" style="bottom:${py(v)}%"><span>${v}</span></div>`;
    for (let v = x0; v <= x1; v += 10) xt += `<span class="ch-xt" style="left:${px(v)}%">${v}</span>`;
    const order = ["unknown", "female", "male"];
    const dots = order.map((k) => points.filter((p) => p.g === k).map((p) =>
      `<i class="ch-dot" style="left:${px(p.h).toFixed(2)}%;bottom:${py(p.w).toFixed(2)}%;background:${COLORS[k]}" ` +
      `title="${NAMES[k]} · ${p.h} ס&quot;מ · ${p.w} ק&quot;ג"></i>`).join("")).join("");
    const keys = activeSeries(points.map((p) => ({ [p.g]: 1 })));
    return legend(keys) +
      `<div class="ch-plot ch-plot--scatter" dir="ltr"><div class="ch-yaxis">${yt}</div>` +
      `<div class="ch-area"><div class="ch-dots">${dots}</div></div>` +
      `<div class="ch-xaxis ch-xaxis--abs">${xt}</div></div>` +
      `<div class="ch-axes"><span>גובה (ס"מ) ←</span><span>↑ משקל (ק"ג)</span></div>`;
  }

  /* ── horizontal bars (HTML): top garments, size ranges, funnel ────────────── */
  function hbars(rows, opts = {}) {
    if (!rows.length) return empty();
    const max = Math.max(1, ...rows.map((r) => r.total));
    return `<ul class="ch-hbars">${rows.map((r, i) => {
      const segs = r.vals
        ? KEYS.map((k) => (r.vals[k] ? `<span style="width:${(r.vals[k] / max) * 100}%;background:${COLORS[k]}" title="${NAMES[k]}: ${r.vals[k]}"></span>` : "")).join("")
        : `<span style="width:${(r.total / max) * 100}%;background:${r.color || COLORS.female}"></span>`;
      return `<li><div class="ch-hbars__row"><span class="ch-hbars__label">${opts.rank ? `<em>${i + 1}</em>` : ""}${esc(r.label)}</span>` +
        `<b>${num(r.total)}${r.suffix ? `<small>${esc(r.suffix)}</small>` : ""}</b></div><div class="ch-hbars__track">${segs}</div></li>`;
    }).join("")}</ul>`;
  }

  /* A big figure pinned to the bottom of a card; fills the space under short lists. */
  const bigStat = (value, caption) =>
    `<div class="ch-big"><b>${esc(value)}</b><span>${esc(caption)}</span></div>`;

  const shortDate = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;

  /* ── the room ─────────────────────────────────────────────────────────────── */
  function render(root, data) {
    if (!root) return;
    const d = (data && data.dist) || null, hes = (data && data.hes) || null;
    if (!d) { root.innerHTML = `<div class="ch-loading">טוען נתונים…</div>`; return; }

    const g = d.genders || {};
    const total = sum(g), known = (g.female || 0) + (g.male || 0);
    const pct = (v) => (total ? `${Math.round((v / total) * 100)}%` : "–");
    const last30 = (d.daily || []).reduce((a, x) => a + sum(x), 0);

    const kpis = [
      ["לקוחות", num(d.users), "נרשמו למערכת"],
      ["סשנים · 30 יום", num(last30), `${num(d.sessions)} בסך הכול`],
      ["נשים", pct(g.female || 0), `${num(g.female || 0)} לקוחות`],
      ["גברים", pct(g.male || 0), `${num(g.male || 0)} לקוחות`],
      ["לא צוין מגדר", pct(g.unknown || 0), known ? `${num(known)} עם מגדר` : "עוד לא נאסף מגדר"],
    ].map(([l, v, s]) => `<div class="ch-kpi"><span>${esc(l)}</span><b>${esc(v)}</b><small>${esc(s)}</small></div>`).join("");

    const sizeItems = d.sizes || [];
    const sizeRows = (d.garments || []).map((x) => ({ label: x.name, total: x.total, vals: { female: x.female, male: x.male, unknown: x.unknown } }));

    let hesHTML = empty("אין עדיין נתוני התלבטות");
    let funnelHTML = empty("אין עדיין נתוני התלבטות");
    if (hes && !hes.missingTable && (hes.hesitations || 0) > 0) {
      const ranges = (hes.ranges || []).slice(0, 6).map((r) => ({ label: r.range, total: r.count, suffix: " לקוחות", color: COLORS.male }));
      hesHTML = hbars(ranges) + (hes.avgSizesConsidered != null ? bigStat(String(hes.avgSizesConsidered), "מידות נבדקו בממוצע") : "");
      const f = [
        { label: "התלבטו בין מידות", total: hes.hesitations || 0, color: COLORS.unknown },
        { label: "בחרו בסוף את המידה המומלצת", total: hes.finalIsRecommended || 0, color: COLORS.female },
        { label: "הוסיפו לסל", total: hes.endedInCart || 0, color: COLORS.male },
      ];
      const conv = hes.hesitations ? Math.round(((hes.endedInCart || 0) / hes.hesitations) * 100) : 0;
      funnelHTML = hbars(f) + bigStat(conv + "%", "מהמתלבטים הוסיפו לסל");
    }

    root.innerHTML =
      `<div class="ch-kpis">${kpis}</div>` +
      `<div class="ch-grid">` +
        card("חלוקה לפי מגדר", "כל הלקוחות", donut(g), "", "ch-span-4") +
        card("מידות מומלצות", "מספר סשנים לכל מידה, לפי מגדר", groupedBars(sizeItems, (i) => i.size), "", "ch-span-8") +
        card("התפלגות גובה", 'טווחים של 5 ס"מ', groupedBars((d.height && d.height.bins) || [], (b) => b.from), "", "ch-span-6") +
        card("התפלגות משקל", 'טווחים של 5 ק"ג', groupedBars((d.weight && d.weight.bins) || [], (b) => b.from), "", "ch-span-6") +
        card("סשנים לאורך זמן", "30 הימים האחרונים", stackedBars(d.daily || [], (x) => shortDate(x.date)), "", "ch-span-8") +
        card("הפריטים הכי נמדדים", "סשנים לפריט, לפי מגדר", hbars(sizeRows, { rank: true }), "", "ch-span-4") +
        card("גובה מול משקל", "נקודה לכל לקוח", scatter(d.points || []), "", "ch-span-6") +
        card("בין אילו מידות מתלבטים", "הזוגות הנפוצים", hesHTML, "", "ch-span-3") +
        card("מהתלבטות לסל", "מה קרה בסוף", funnelHTML, "", "ch-span-3") +
      `</div>`;
  }

  global.PearCharts = { render, donut, groupedBars, stackedBars, scatter, hbars, axisMax, _esc: esc };
})(window);
