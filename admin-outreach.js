/* =============================================================================
   PEAR · Admin - the "Outreach" room (GET /api/admin/outreach, lib/outreach.js)
   Read-only: the outreach agents and the Product Hunt poll fill it.
   ============================================================================= */
window.PearOutreach = (root, { api, esc, skeleton, get, put, isOpen }) => {
  const REFRESH_MS = 60_000, STEP = 50;
  const STAGES = { new: "חדש", requested: "נשלחה בקשה", accepted: "אישרו", pitched: "נשלחה הצעה", followup: "פולואפ", replied: "ענו",
    meeting: "פגישה", won: "נסגר", lost: "לא נסגר", not_interested: "לא מעוניינים", not_fit: "לא מתאים", bounced: "מייל חזר" };
  const METRICS = { followers: "עוקבים", impressions: "חשיפות", page_views: "צפיות בעמוד", visitors: "מבקרים", unique_visitors: "מבקרים ייחודיים",
    clicks: "קליקים", reactions: "תגובות אימוג'י", likes: "לייקים", comments: "תגובות", shares: "שיתופים", posts: "פוסטים", replies: "מענים", opened: "נפתחו", bounced: "חזרו" };
  const SOURCES = { linkedin: "לינקדאין", email: "מייל", producthunt: "Product Hunt" };
  const num = (n) => Number(n || 0).toLocaleString("en-US");
  const day = (iso) => iso ? new Date(iso).toLocaleDateString("he-IL", { day: "numeric", month: "numeric", year: "2-digit", timeZone: "Asia/Jerusalem" }) : "";
  const ddmm = (d) => `${+d.slice(8)}.${+d.slice(5, 7)}`;
  const $ = (sel) => root.querySelector(sel);

  root.innerHTML = `
    <p class="error" role="alert" data-el="error" hidden></p>
    <div class="ch-kpis" data-el="kpis">${skeleton.blocks(5, "sk-tile")}</div>
    <section class="card ph" data-el="ph">${skeleton.blocks(1, "sk-ph")}</section>
    <div class="two-col">
      <section class="card"><h2 class="card__title">משפך</h2><div data-el="funnel">${skeleton.blocks(4)}</div></section>
      <section class="card"><h2 class="card__title">נתוני עמודים וערוצים</h2><div data-el="metrics">${skeleton.blocks(4)}</div></section>
    </div>
    <section class="card">
      <h2 class="card__title">לפי יום, 30 הימים האחרונים</h2>
      <div class="days" data-el="days">${skeleton.blocks(3, "sk-spark")}</div>
    </section>
    <section class="card">
      <h2 class="card__title">אנשי קשר</h2>
      <div class="contact-tools">
        <input type="search" data-el="search" placeholder="חיפוש לפי שם, חברה, תפקיד או מדינה" aria-label="חיפוש אנשי קשר">
        <select data-el="stage" aria-label="סינון לפי שלב"><option value="">כל השלבים</option></select>
      </div>
      <div class="table-scroll"><table class="data-table">
        <thead><tr><th>שם</th><th>חברה</th><th>מדינה</th><th>ערוץ</th><th>שלב</th><th>בקשה</th><th>אישור</th><th>הצעה</th><th>מענה</th></tr></thead>
        <tbody data-el="rows">${skeleton.rows(9, 6)}</tbody>
      </table></div>
      <p class="empty" data-el="none" hidden></p>
      <button class="dash-btn full-page-trigger" type="button" data-el="more" hidden>עוד אנשי קשר</button>
    </section>`;
  const el = Object.fromEntries([...root.querySelectorAll("[data-el]")].map((e) => [e.dataset.el, e]));

  let data = null, shown = STEP, timer = null, busy = false;
  const seen = {};
  /* Replaces a block only when its markup changed. */
  const draw = (name, html) => { if (seen[name] !== html) { seen[name] = html; el[name].innerHTML = html; } };

  function kpis(s) {
    const tile = (label, value, note) => `<div class="ch-kpi"><span>${label}</span><b>${value}</b><small>${note}</small></div>`;
    return tile("בקשות שנשלחו", num(s.requests), `${num(s.contacts)} אנשי קשר`) +
      tile("אישרו", num(s.accepted), s.accept_rate == null ? "אין עדיין בקשות" : `${s.accept_rate}% מהבקשות`) +
      tile("הצעות שנשלחו", num(s.pitches), "כולל מיילים") +
      tile("ענו", num(s.replies), s.reply_rate == null ? "אין עדיין הצעות" : `${s.reply_rate}% מההצעות`) +
      tile("מיילים", num(s.emails), "נשלחו");
  }

  function funnel(s) {
    const steps = [["בקשות", s.requests, ""], ["אישרו", s.accepted, s.accept_rate == null ? "" : `${s.accept_rate}% מהבקשות`],
      ["הצעות", s.pitches, ""], ["ענו", s.replies, s.reply_rate == null ? "" : `${s.reply_rate}% מההצעות`]];
    const max = Math.max(1, ...steps.map((x) => x[1]));
    return `<ol class="funnel">${steps.map(([label, n, note]) =>
      `<li><div><span>${label}</span><b>${num(n)}</b><small>${note}</small></div><i><em style="width:${(n / max) * 100}%"></em></i></li>`).join("")}</ol>`;
  }

  /* Three small charts of one series each, every one on its own scale. */
  function days(rows) {
    const chart = (key, label) => {
      const max = Math.max(1, ...rows.map((r) => r[key])), total = rows.reduce((n, r) => n + r[key], 0);
      return `<figure class="day"><figcaption><span>${label}</span><b>${num(total)}</b></figcaption>
        <div class="day__bars" dir="ltr" role="img" aria-label="${label}: ${total} ב-30 ימים, שיא ${max} ביום">${rows.map((r) =>
          `<span data-tip="${ddmm(r.day)}: ${r[key]}"><i style="height:${(r[key] / max) * 100}%"></i></span>`).join("")}</div>
        <div class="day__axis" dir="ltr"><span>${ddmm(rows[0].day)}</span><span>${ddmm(rows.at(-1).day)}</span></div></figure>`;
    };
    return chart("requests", "בקשות") + chart("accepted", "אישורים") + chart("replies", "מענים") +
      `<details class="day-table"><summary>הנתונים בטבלה</summary><div class="table-scroll"><table class="data-table data-table--wide">
        <thead><tr><th>יום</th><th>בקשות</th><th>אישורים</th><th>הצעות</th><th>מענים</th></tr></thead>
        <tbody>${rows.slice().reverse().map((r) => `<tr><td>${ddmm(r.day)}</td><td>${r.requests}</td><td>${r.accepted}</td><td>${r.pitches}</td><td>${r.replies}</td></tr>`).join("")}</tbody></table></div></details>`;
  }

  function metrics(list) {
    const rows = list.filter((m) => m.source !== "producthunt");
    if (!rows.length) return `<p class="empty">עדיין אין נתונים. הם יופיעו כאן כשהסוכן ישלח אותם.</p>`;
    return `<ul class="metrics">${rows.map((m) => {
      const change = m.day_ago == null ? 0 : m.value - m.day_ago;
      return `<li><span>${esc(METRICS[m.key] || m.key.replace(/_/g, " "))}<small>${esc(SOURCES[m.source] || m.source)}, ${day(m.captured_at)}</small></span>
        <b>${num(m.value)}${change ? `<small dir="ltr">${change > 0 ? "+" : ""}${num(change)}</small>` : ""}</b></li>`;
    }).join("")}</ul>`;
  }

  function productHunt(ph, list) {
    const value = (key) => list.find((m) => m.source === "producthunt" && m.key === key);
    const votes = value("votes"), left = Date.parse(ph.launch_at) - Date.now(), daysLeft = Math.ceil(left / 86_400_000);
    const when = left > 0 ? `ההשקה ביום ראשון 3.1 בשעה 10:01, ${daysLeft === 1 ? "בעוד פחות מיממה" : `בעוד ${daysLeft} ימים`}` : "ההשקה: יום ראשון 3.1";
    const note = !votes ? "עדיין אין נתונים מ-Product Hunt. הם יופיעו כאן כשהסוכן ישלח אותם."
      : `עודכן ${new Date(votes.captured_at).toLocaleString("he-IL", { day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" })}`;
    const max = Math.max(1, ...ph.votes);
    const stat = (label, m, prefix = "") => `<div><b>${m ? prefix + num(m.value) : "–"}</b><span>${label}</span></div>`;
    return `<div class="ph__head"><h2>Product Hunt</h2><p>${when}</p>
        ${ph.slug ? `<a class="dash-btn" href="https://www.producthunt.com/posts/${encodeURIComponent(ph.slug)}" target="_blank" rel="noopener">לעמוד ההשקה</a>` : ""}</div>
      <div class="ph__stats">${stat("הצבעות", votes)}${stat("תגובות", value("comments"))}${stat("מקום היום", value("rank"), "#")}</div>
      ${ph.votes.length > 1 ? `<div class="spark ph__spark" dir="ltr" role="img" aria-label="ההצבעות לאורך זמן">${ph.votes.map((v) => `<i style="height:${Math.max(3, (v / max) * 100)}%"></i>`).join("")}</div>` : ""}
      <p class="ph__note">${note}</p>`;
  }

  function contacts() {
    const words = el.search.value.trim().toLowerCase().split(/\s+/).filter(Boolean), stage = el.stage.value;
    const hits = data.contacts.filter((c) => (!stage || c.stage === stage) &&
      (!words.length || ((text) => words.every((w) => text.includes(w)))([c.name, c.company, c.role, c.country, c.channel, c.notes].join(" ").toLowerCase())));
    draw("rows", hits.slice(0, shown).map((c) => `<tr>
      <td data-label="שם"><span class="garment-name">${esc(c.name)}</span>${c.role ? `<small class="sub">${esc(c.role)}</small>` : ""}${c.notes ? `<small class="sub">${esc(c.notes)}</small>` : ""}</td>
      <td data-label="חברה">${esc(c.company || "")}</td><td data-label="מדינה">${esc(c.country || "")}</td>
      <td data-label="ערוץ">${esc(SOURCES[c.channel] || c.channel || "")}</td>
      <td data-label="שלב"><span class="pill pill--${esc(c.stage)}">${esc(STAGES[c.stage] || c.stage)}</span></td>
      <td data-label="בקשה" class="cell-time">${day(c.request_sent_at)}</td><td data-label="אישור" class="cell-time">${day(c.accepted_at)}</td>
      <td data-label="הצעה" class="cell-time">${day(c.pitch_sent_at)}</td><td data-label="מענה" class="cell-time">${day(c.replied_at)}</td></tr>`).join(""));
    el.none.hidden = hits.length > 0;
    el.none.textContent = data.contacts.length ? "אין תוצאות לחיפוש הזה." : "עדיין אין אנשי קשר. הם יופיעו כאן כשהסוכנים ישלחו אותם.";
    el.more.hidden = hits.length <= shown;
  }

  function render(d) {
    data = d;
    draw("kpis", kpis(d.summary));
    draw("ph", productHunt(d.product_hunt, d.metrics));
    draw("funnel", funnel(d.summary));
    draw("metrics", metrics(d.metrics));
    if (!root.querySelector(".day-table[open]")) draw("days", days(d.summary.daily));
    const stages = [...new Set(d.contacts.map((c) => c.stage))], was = el.stage.value;
    draw("stage", `<option value="">כל השלבים</option>` + stages.map((s) => `<option value="${esc(s)}">${esc(STAGES[s] || s)}</option>`).join(""));
    el.stage.value = stages.includes(was) ? was : "";
    contacts();
  }

  async function load() {
    if (busy) return;
    busy = true;
    try {
      let d = await api("/outreach?_=" + Date.now());
      render(d);
      const r = await api("/outreach/refresh", {});
      if (r.updated) render(d = await api("/outreach?_=" + Date.now()));
      const bad = r.inbox.rejected.length, trouble = r.inbox.state === "error" && !bad ? "תיבת הנתונים של הסוכנים לא נקראה. מוצגים הנתונים שנשמרו."
        : bad ? `${bad === 1 ? "פריט אחד מתיבת הסוכנים לא נשמר" : bad + " פריטים מתיבת הסוכנים לא נשמרו"}. הסיבה הראשונה: ${r.inbox.rejected[0].reason}` : "";
      /* The browser keeps the newest 300; the full list arrives a moment later. */
      put("outreach", { ...d, contacts: d.contacts.slice(0, 300) });
      el.error.textContent = trouble; el.error.hidden = !trouble;
    } catch (err) {
      el.error.textContent = err.message; el.error.hidden = false;
      if (!data) ["kpis", "ph", "funnel", "metrics", "days", "rows"].forEach((k) => draw(k, `<!---->`));
    }
    busy = false;
  }

  el.search.addEventListener("input", () => { shown = STEP; if (data) contacts(); });
  el.stage.addEventListener("change", () => { shown = STEP; if (data) contacts(); });
  el.more.addEventListener("click", () => { shown += STEP; contacts(); });

  return {
    refresh: load,
    show() {
      const kept = !data && get("outreach");
      if (kept) render(kept);
      load();
      clearInterval(timer);
      timer = setInterval(() => {
        if (!isOpen("outreach")) { clearInterval(timer); return; }
        if (document.visibilityState === "visible") load();
      }, REFRESH_MS);
    },
  };
};
