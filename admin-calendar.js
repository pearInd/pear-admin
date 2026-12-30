/* =============================================================================
   PEAR · Admin - a month and week calendar (used by admin-meetings.js)
   Days are Israeli days as text ("2027-01-05"), so no clock or time zone of the browser is involved.
   One week markup for both sizes: a time grid on a desktop, a list of days on a phone (admin.css).
   ============================================================================= */
window.PearCalendar = (root, { esc, today, mode = "month", onOpen, onDay, onMode }) => {
  const DAY = 864e5, HOUR = 56, SHOWN = 3;
  const at = (d) => Date.parse(d + "T00:00:00Z"), iso = (t) => new Date(t).toISOString().slice(0, 10);
  const say = (t, o) => new Intl.DateTimeFormat("he-IL", { timeZone: "UTC", ...o }).format(t);
  const sunday = (t) => t - new Date(t).getUTCDay() * DAY;
  const mins = (time) => +time.slice(0, 2) * 60 + +time.slice(3);
  const until = (m) => { const e = mins(m.time) + m.duration_min; return `${String(Math.floor(e / 60) % 24).padStart(2, "0")}:${String(e % 60).padStart(2, "0")}`; };
  let items = [], cursor = today(), picked = null, touch = null;

  root.classList.add("cal");
  root.innerHTML = `
    <header class="cal__bar">
      <h2 class="cal__title" aria-live="polite"></h2>
      <div class="cal__nav">
        <button type="button" class="dash-btn cal__arrow" data-cal="-1" aria-label="הקודם"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg></button>
        <button type="button" class="dash-btn" data-cal="0">היום</button>
        <button type="button" class="dash-btn cal__arrow" data-cal="1" aria-label="הבא"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg></button>
      </div>
      <div class="seg cal__mode" role="group" aria-label="תצוגה"><button type="button" data-mode="month">חודש</button><button type="button" data-mode="week">שבוע</button></div>
    </header>
    <div class="cal__stage"></div>`;
  const title = root.querySelector(".cal__title"), stage = root.querySelector(".cal__stage");

  const on = (d) => items.filter((m) => m.date === d).sort((a, b) => a.time.localeCompare(b.time));
  const kind = (m) => `ev ev--${m.status}${Date.parse(m.starts_at) + m.duration_min * 6e4 < Date.now() ? " is-past" : ""}`;
  const event = (m, style = "") => `<button type="button" class="${kind(m)}" data-open="${esc(m.id)}" title="${esc(`${m.brand_name}, ${m.time}`)}"${style ? ` style="${style}"` : ""}><time>${esc(m.time)}<i> עד ${until(m)}</i></time><b>${esc(m.brand_name)}</b>${m.meeting_type ? `<small>${esc(m.meeting_type)}</small>` : ""}</button>`;
  const dayButton = (d, n, text) => `<button type="button" class="cal__day" data-day="${d}" aria-pressed="${d === picked}" aria-label="${say(at(d), { weekday: "long", day: "numeric", month: "long" })}${n ? `, פגישות: ${n}` : ""}">${text}</button>`;
  const state = (d) => `${d === today() ? " is-today" : ""}${d === picked ? " is-picked" : ""}`;

  function month() {
    const first = at(cursor.slice(0, 7) + "-01"), next = new Date(first); next.setUTCMonth(next.getUTCMonth() + 1);
    const cells = [];
    for (let t = sunday(first); t < next.getTime() || cells.length % 7; t += DAY) {
      const d = iso(t), list = on(d), more = list.length - SHOWN;
      cells.push(`<div class="cal__cell${state(d)}${d.slice(0, 7) === cursor.slice(0, 7) ? "" : " is-out"}">${dayButton(d, list.length, +d.slice(8))}
        <div class="cal__events">${list.slice(0, more === 1 ? SHOWN + 1 : SHOWN).map((m) => event(m)).join("")}${more > 1 ? `<span class="cal__more">ועוד ${more}</span>` : ""}</div></div>`);
    }
    return `<div class="cal__names" aria-hidden="true">${["א׳", "ב׳", "ג׳", "ד׳", "ה׳", "ו׳", "ש׳"].map((n) => `<span>${n}</span>`).join("")}</div><div class="cal__month">${cells.join("")}</div>`;
  }

  /* Meetings that overlap share the column side by side. */
  function lanes(list) {
    const out = []; let group = [], end = -1;
    const close = () => { const n = Math.max(...group.map((g) => g.lane)) + 1; group.forEach((g) => { g.of = n; }); out.push(...group); group = []; };
    for (const m of list) {
      const from = mins(m.time), to = from + Math.max(30, m.duration_min);
      if (group.length && from >= end) { close(); end = -1; }
      let lane = 0; while (group.some((g) => g.lane === lane && g.to > from)) lane++;
      group.push({ m, from, to, lane }); end = Math.max(end, to);
    }
    if (group.length) close();
    return out;
  }
  function week() {
    const start = sunday(at(cursor)), days = Array.from({ length: 7 }, (_, i) => iso(start + i * DAY)), all = days.flatMap(on);
    const lo = Math.min(8, ...all.map((m) => Math.floor(mins(m.time) / 60))), hi = Math.min(24, Math.max(19, ...all.map((m) => Math.ceil((mins(m.time) + m.duration_min) / 60))));
    return `<div class="cal__week" style="--rows:${hi - lo};--hour:${HOUR}px"><div class="cal__hours" aria-hidden="true">${Array.from({ length: hi - lo }, (_, i) => `<span>${String(lo + i).padStart(2, "0")}:00</span>`).join("")}</div>${days.map((d) => {
      const list = on(d);
      return `<div class="cal__col${state(d)}${list.length ? "" : " is-free"}">${dayButton(d, list.length, `<small>${say(at(d), { weekday: "short" })}</small><b>${+d.slice(8)}</b>`)}
        <div class="cal__track">${lanes(list).map((g) => event(g.m, `--from:${((g.from - lo * 60) / 60).toFixed(3)};--len:${((g.to - g.from) / 60).toFixed(3)};--lane:${g.lane};--of:${g.of}`)).join("")}</div></div>`;
    }).join("")}</div>`;
  }

  function heading() {
    if (mode === "month") return say(at(cursor), { month: "long", year: "numeric" });
    const a = sunday(at(cursor)), b = a + 6 * DAY, same = iso(a).slice(0, 7) === iso(b).slice(0, 7);
    return `${say(a, same ? { day: "numeric" } : { day: "numeric", month: "long" })} עד ${say(b, { day: "numeric", month: "long" })}`;
  }
  let drawn = "";
  function draw(move = "") {
    const html = mode === "week" ? week() : month();
    title.textContent = heading();
    root.querySelectorAll("[data-mode]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === mode)));
    if (html === drawn) return;
    drawn = html;
    const focus = stage.contains(document.activeElement) && document.activeElement.dataset.day;
    stage.innerHTML = `<div class="cal__page${move ? " is-" + move : ""}">${html}</div>`;
    if (focus) stage.querySelector(`[data-day="${focus}"]`)?.focus({ preventScroll: true });
  }
  function step(n) {
    if (n === 0) cursor = today();
    else if (mode === "week") cursor = iso(at(cursor) + n * 7 * DAY);
    else { const d = new Date(at(cursor.slice(0, 7) + "-01")); d.setUTCMonth(d.getUTCMonth() + n); cursor = iso(d.getTime()); }
    draw(n > 0 ? "next" : n < 0 ? "prev" : "fade");
  }

  root.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.open) return onOpen(b.dataset.open);
    if (b.dataset.cal) return step(+b.dataset.cal);
    if (b.dataset.mode && b.dataset.mode !== mode) { mode = b.dataset.mode; if (picked) cursor = picked; onMode(mode); return draw("fade"); }
    if (b.dataset.day) { picked = picked === b.dataset.day ? null : b.dataset.day; if (picked) cursor = picked; draw(); onDay(picked); }
  });
  /* A sideways swipe turns the page; in Hebrew the next one is on the left. */
  stage.addEventListener("touchstart", (e) => { touch = e.touches.length === 1 ? [e.touches[0].clientX, e.touches[0].clientY] : null; }, { passive: true });
  stage.addEventListener("touchend", (e) => {
    if (!touch) return;
    const dx = e.changedTouches[0].clientX - touch[0], dy = e.changedTouches[0].clientY - touch[1]; touch = null;
    if (Math.abs(dx) > 56 && Math.abs(dx) > 2 * Math.abs(dy)) step(dx > 0 ? 1 : -1);
  }, { passive: true });

  return {
    set(list) { items = list; draw(); },
    go(day) { cursor = day; draw("fade"); },
    clear() { picked = null; draw(); },
    get picked() { return picked; },
  };
};
