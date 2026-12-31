/* =============================================================================
   PEAR · Admin - the "Meetings" room (/api/admin/meetings, lib/meetings.js)
   The page is the calendar. The form lives in the "+" panel, and a meeting opens in a sheet with
   everything about it. "Prepare" only writes text. "Save" keeps a draft. Mail leaves on "Send"
   alone, after a confirmation that names who gets it. Type, purpose, highlights, notes and the
   preparation are ours: they never enter the mail or the calendar event.
   ============================================================================= */
window.PearMeetings = (root, { api, esc, skeleton, get, put, form, sheet, go, prefs, compose, closeCreate }) => {
  const STATUS = { draft: "טיוטה", sending: "בשליחה", sent: "נשלחה", failed: "השליחה נכשלה", cancelled: "בוטלה" };
  const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jerusalem" });

  /* The list grows by itself: a type typed once is offered again, with the purpose it last had. */
  const TYPES = {
    "פגישה ראשונה": "להכיר, להראות את PEAR בשידור חי ולהבין אם יש התאמה.",
    "דמו": "להראות את PEAR על מוצרים מהאתר של המותג.",
    "פגישת המשך": "לענות על השאלות הפתוחות ולסכם את הצעד הבא.",
    "סקירת פיילוט": "לעבור על נתוני הפיילוט ולהחליט איך ממשיכים.",
  };
  const PREP = [["sells", "מה החנות מוכרת"], ["platform", "פלטפורמה"], ["sizing", "מידות והחזרות"], ["talking", "נקודות לשיחה"], ["bring", "מה להביא"], ["ask", "מה לשאול"]];
  const NEW_TYPE = "+";

  root.innerHTML = `
    <section class="card" data-el="cal">${skeleton.blocks(1, "sk-cal")}</section>
    <section class="card">
      <div class="agenda__head"><h2 class="card__title" data-el="day">הפגישות הקרובות</h2><button class="dash-btn" type="button" data-act="upcoming" data-el="upcoming" hidden>כל הקרובות</button></div>
      <div class="meet-list" data-el="list">${skeleton.blocks(2, "sk-meet")}</div>
    </section>
    <section class="card google" data-el="google">${skeleton.blocks(1)}</section>`;
  form.innerHTML = `
      <h2 class="card__title" data-el="heading">פגישה חדשה</h2>
      <form class="meet" data-el="form" novalidate>
        <label class="brand-field"><span>מותג (בחירה או הקלדה)</span><input name="brand_name" list="meetBrands" maxlength="80" autocomplete="off"></label>
        <datalist id="meetBrands"></datalist>
        <label class="brand-field"><span>כתובת האתר</span><input name="site_domain" dir="ltr" inputmode="url" autocapitalize="off" autocomplete="off" placeholder="fox.co.il"></label>
        <label class="brand-field"><span>שם איש הקשר</span><input name="contact_name" maxlength="80" autocomplete="off"></label>
        <label class="brand-field"><span>אימייל איש הקשר</span><input name="contact_email" type="email" dir="ltr" autocomplete="off"></label>
        <label class="brand-field"><span>סוג הפגישה</span><select name="meeting_type"></select></label>
        <label class="brand-field"><span>מטרה (רק אצלנו)</span><textarea name="purpose" rows="2" maxlength="1000"></textarea></label>
        <label class="brand-field"><span>תאריך</span><input name="date" type="date" min="${today()}"></label>
        <label class="brand-field"><span>שעה (שעון ישראל)</span><input name="time" type="time" step="300"></label>
        <p class="meet__hint meet__wide" role="status" data-el="hours" hidden></p>
        <label class="brand-field"><span>משך</span><select name="duration_min"><option value="15">15 דקות</option><option value="30" selected>30 דקות</option><option value="45">45 דקות</option><option value="60">שעה</option><option value="90">שעה וחצי</option></select></label>
        <fieldset class="brand-field lang"><legend>שפת ההזמנה</legend><div>
          <label><input type="radio" name="lang" value="he" checked><span>עברית</span></label>
          <label><input type="radio" name="lang" value="en"><span>English</span></label></div></fieldset>
        <label class="brand-field meet__wide"><span>משתתף פנימי נוסף, בעותק נסתר (לא חובה)</span><input name="extra_email" type="email" dir="ltr" autocomplete="off"></label>
        <button class="dash-btn meet__wide" type="button" data-act="prepare">הכנת הזמנה</button>
        <div class="meet__text meet__wide" data-el="text" hidden>
          <label class="brand-field"><span>נושא המייל</span><input name="subject" maxlength="200" dir="auto"></label>
          <label class="brand-field"><span>טקסט ההזמנה</span><textarea name="invite_text" rows="11" maxlength="5000" dir="auto"></textarea></label>
          <p class="meet__hint" data-el="source"></p>
          <div class="meet__actions">
            <button class="dash-btn is-primary" type="button" data-act="send">שליחה ללקוח</button>
            <button class="dash-btn" type="button" data-act="save">שמירת טיוטה</button>
          </div>
        </div>
        <button class="dash-btn meet__wide" type="button" data-act="reset" data-el="reset" hidden>מעבר לפגישה חדשה</button>
        <p class="brand-msg meet__wide" role="status" data-el="msg"></p>
      </form>`;
  const el = Object.fromEntries([...root.querySelectorAll("[data-el]"), ...form.querySelectorAll("[data-el]")].map((e) => [e.dataset.el, e]));
  const f = el.form.elements;

  let data = null, brands = [], editing = null, written = "", notice = "", cal = null, auto = "";
  const seen = {};
  const draw = (name, html) => { if (seen[name] !== html) { seen[name] = html; el[name].innerHTML = html; } };
  const say = (text, bad) => { el.msg.textContent = text; el.msg.classList.toggle("is-bad", !!bad); };

  /* ── drawing ── */
  function google(g) {
    const text = g.missingTable ? ["היומן עדיין לא זמין", "יש להריץ את supabase_setup_v22.sql ב-Supabase."]
      : g.connected ? [`היומן שלך מחובר: <bdi>${esc(g.email)}</bdi>`, "האירוע וקישור ה-Meet נוצרים ביומן הזה. ההזמנה יוצאת במייל מ-yair@pear-ai.io, עם העתק לאיתי."]
      : ["היומן שלך עדיין לא מחובר", "כדי לשלוח הזמנות צריך לחבר את Google בעמוד האישי."];
    return `<span class="google__dot${g.connected ? " is-on" : ""}" aria-hidden="true"></span>
      <div><b>${text[0]}</b><p>${text[1]}</p>${notice ? `<p class="google__notice">${esc(notice)}</p>` : ""}</div>
      ${g.connected ? "" : `<button class="dash-btn is-primary" type="button" data-act="connect">לעמוד האישי</button>`}`;
  }

  const isPast = (m) => Date.parse(m.starts_at) + m.duration_min * 60_000 < Date.now();
  const statusPill = (m) => `<span class="pill pill--${m.status}">${m.status === "sent" && isPast(m) ? "הסתיימה" : STATUS[m.status]}</span>`;
  const dayName = (d, o = { weekday: "long", day: "numeric", month: "long" }) => new Intl.DateTimeFormat("he-IL", { timeZone: "UTC", ...o }).format(Date.parse(d + "T00:00:00Z"));
  function item(m) {
    const [, mo, d] = m.date.split("-");
    return `<button type="button" class="meet-item" data-act="open" data-id="${esc(m.id)}">
      <span class="meet-item__date"><b>${+d}</b><span>${dayName(m.date, { month: "short" })}</span></span>
      <span class="meet-item__main">
        <b><bdi>${esc(m.brand_name)}</bdi></b>
        <span>${esc(m.time)}, ${m.duration_min} דקות${m.meeting_type ? ` · ${esc(m.meeting_type)}` : ""}</span>
        ${m.purpose ? `<span class="meet-item__why">${esc(m.purpose)}</span>` : ""}
        ${m.error ? `<span class="is-bad">${esc(m.error)}</span>` : ""}
      </span>
      ${statusPill(m)}</button>`;
  }
  function agenda() {
    const day = cal.picked, all = [...data.meetings].reverse();     // the server sends the latest first
    const list = day ? all.filter((m) => m.date === day) : all.filter((m) => !isPast(m) && m.status !== "cancelled").slice(0, 6);
    el.day.textContent = day ? dayName(day) : "הפגישות הקרובות";
    el.upcoming.hidden = !day;
    draw("list", list.length ? list.map(item).join("") : `<p class="empty">${day ? "אין פגישות ביום הזה." : "אין פגישות קרובות. אפשר לקבוע אחת בכפתור +."}</p>`);
  }

  function render(d) {
    data = d; el.cal.hidden = false;
    draw("google", google(d.google));
    if (!cal) {
      el.cal.innerHTML = "";
      cal = window.PearCalendar(el.cal, { esc, today, mode: get("meet-view") || "month", onMode: (v) => put("meet-view", v), onDay: agenda, onOpen: openMeeting });
    }
    cal.set(d.meetings);
    agenda(); fillTypes(f.meeting_type);
  }

  /* ── types ── */
  const typeNames = () => [...new Set([...Object.keys(TYPES), ...(data?.meetings || []).map((m) => m.meeting_type).filter(Boolean)])];
  const purposeOf = (type) => TYPES[type] || (data?.meetings || []).find((m) => m.meeting_type === type && m.purpose)?.purpose || "";
  function fillTypes(select, value = select.value) {
    const names = typeNames(); if (value && value !== NEW_TYPE && !names.includes(value)) names.push(value);
    select.innerHTML = names.map((n) => `<option>${esc(n)}</option>`).join("") + `<option value="${NEW_TYPE}">סוג חדש…</option>`;
    select.value = value || names[0]; select.dataset.was = select.value;
  }
  /* "New type" asks for its name. The purpose follows the type until someone writes their own. */
  function typeChanged(select, purpose) {
    const was = select.dataset.was;
    if (select.value === NEW_TYPE) {
      const name = (prompt("שם הסוג החדש:") || "").replace(/\s+/g, " ").trim().slice(0, 60);
      if (!name || name === NEW_TYPE) { select.value = was; return false; }
      fillTypes(select, name);
    }
    select.dataset.was = select.value;
    if (!purpose.value.trim() || purpose.value.trim() === purposeOf(was)) { purpose.value = purposeOf(select.value); grow(purpose); }
    return true;
  }
  const grow = (t) => { t.style.height = "auto"; if (t.scrollHeight) t.style.height = t.scrollHeight + 2 + "px"; };
  function setBrands(list) {
    brands = list;
    form.querySelector("#meetBrands").innerHTML = list.map((b) => `<option value="${esc(b.name)}">`).join("");
  }

  /* ── loading ── */
  async function load() {
    api("/brands?_=" + Date.now()).then((r) => setBrands(r.brands)).catch(() => {});
    try {
      const d = await api("/meetings?_=" + Date.now());
      render(d); put("meetings", d);
    } catch (err) {
      if (!data) { draw("google", `<p class="is-bad">${esc(err.message)}</p>`); draw("list", ""); if (!cal) { el.cal.innerHTML = ""; el.cal.hidden = true; } }
      else { notice = err.message; draw("google", google(data.google)); }
    }
  }

  /* ── the form ── */
  const values = () => ({ ...Object.fromEntries(new FormData(el.form)), duration_min: Number(f.duration_min.value) });
  const showText = (on) => { el.text.hidden = !on; };
  function edit(m) {
    editing = m?.id || null;
    el.form.reset();
    if (m) {
      if (![...f.duration_min.options].some((o) => o.value === String(m.duration_min))) f.duration_min.add(new Option(`${m.duration_min} דקות`, m.duration_min));
      for (const k of ["brand_name", "site_domain", "contact_name", "contact_email", "extra_email", "date", "time", "duration_min", "lang", "purpose", "subject", "invite_text"]) f[k].value = m[k] ?? "";
    }
    fillTypes(f.meeting_type, m ? m.meeting_type || Object.keys(TYPES)[0] : Object.keys(TYPES)[0]);
    usual(!m);
    if (!m) { f.purpose.value = purposeOf(f.meeting_type.value); if (cal?.picked >= today()) f.date.value = cal.picked; }
    written = "";
    el.heading.textContent = m ? `פגישה עם ${m.brand_name}` : "פגישה חדשה";
    el.reset.hidden = !m; el.source.textContent = "";
    showText(!!m); say("");
  }

  /* The usual length, language and hours, from the personal page. A meeting that exists keeps its own. */
  let mine = {};
  function usual(isNew) {
    if (isNew) { if (mine.meeting_duration) f.duration_min.value = mine.meeting_duration; if (mine.meeting_lang) f.lang.value = mine.meeting_lang; }
    hours();
  }
  function hours() {
    const day = f.date.value && new Date(f.date.value + "T00:00:00Z").getUTCDay(), t = f.time.value, off = day !== "" && mine.work_days?.length && !mine.work_days.includes(day);
    const late = t && ((mine.work_from && t < mine.work_from) || (mine.work_to && t >= mine.work_to));
    el.hours.textContent = off ? "היום הזה לא מסומן בימי העבודה שלך." : late ? "השעה הזאת מחוץ לשעות העבודה שלך." : "";
    el.hours.hidden = !el.hours.textContent;
  }

  async function save() {
    const { meeting } = await api("/meetings" + (editing ? "/" + editing : ""), values());
    editing = meeting.id; el.reset.hidden = false;
    return meeting;
  }

  const actions = {
    connect() { go("profile"); },

    async prepare() {
      const now = f.invite_text.value.trim();
      if (now && now !== written && !confirm("להחליף את הטקסט הקיים בטקסט חדש?")) return;
      showText(true); el.text.classList.add("is-writing"); say("");
      try {
        const r = await api("/meetings/prepare", values());
        f.subject.value = r.subject; f.invite_text.value = written = r.text;
        el.source.textContent = r.source === "ai" ? "הטקסט נכתב לפי המותג והאתר שלו. אפשר לערוך אותו לפני השליחה."
          : r.why === "credit" ? "זה נוסח קבוע: אין קרדיט ב-Vercel AI Gateway. אפשר לערוך אותו."
          : r.why === "unconfigured" ? "זה נוסח קבוע: הכתיבה האוטומטית אינה זמינה בשרת הזה. אפשר לערוך אותו." : "זה נוסח קבוע, כי הכתיבה האוטומטית לא הצליחה. אפשר לערוך או לנסות שוב.";
      } catch (err) { if (!now) showText(false); throw err; }
      finally { el.text.classList.remove("is-writing"); }
    },

    async save() { const m = await save(); say("הטיוטה נשמרה. לא נשלח כלום."); await load(); cal.go(m.date); },

    async send() {
      const v = values();
      if (!data?.google.connected) throw new Error("יש לחבר את Google בעמוד האישי לפני השליחה.");
      const m = await save();
      const extra = m.extra_email ? `\nועותק נסתר אל ${m.extra_email}` : "";
      const [y, mo, d] = m.date.split("-");
      if (!confirm(`לשלוח את ההזמנה?\n\n${v.contact_name}, ${m.contact_email}\nעם העתק אל itai@pear-ai.io${extra}\n\n${+d}.${+mo}.${y} בשעה ${m.time}, ${m.duration_min} דקות`)) { say("נשמר כטיוטה. לא נשלח כלום."); return load(); }
      say("שולח…");
      try { await api(`/meetings/${m.id}/send`, {}); }
      catch (err) { await load(); throw err; }
      edit(null); await load(); closeCreate(); openMeeting(m.id, "ההזמנה נשלחה.");
    },

    reset() { edit(null); },
    open(btn) { openMeeting(btn.dataset.id); },
    upcoming() { cal.clear(); agenda(); },
  };

  /* ── one meeting ── */
  let shown = null, pending = {}, timer = 0, saving = Promise.resolve();
  const box = (name, attr = "data-note") => sheet.body.querySelector(`[${attr}="${name}"]`);
  const status = (text, bad) => { const s = sheet.body.querySelector("[data-saved]"); if (s) { s.textContent = text; s.classList.toggle("is-bad", !!bad); } };
  const area = (label, attr, value, place = "") => `<label class="note"><span>${label}</span><textarea ${attr} rows="1" placeholder="${place}">${esc(value || "")}</textarea></label>`;
  const link = (href, text, primary) => `<a class="dash-btn${primary ? " is-primary" : ""}" href="${esc(href)}" target="_blank" rel="noopener">${text}</a>`;
  function prepSource(p) {
    if (!p) return "אין עדיין הכנה. היא נכתבת מהאתר של המותג, ואפשר לערוך הכול.";
    const site = p.site === false ? " האתר לא נקרא." : "";
    if (p.source === "ai") return "נכתב לפי האתר של המותג. כדאי לבדוק את העובדות לפני הפגישה." + site;
    return (p.why === "credit" ? "רשימה קבועה עם מה שנמצא באתר, כי אין קרדיט ב-Vercel AI Gateway."
      : p.why === "unconfigured" ? "רשימה קבועה עם מה שנמצא באתר. הכתיבה עם AI אינה זמינה בשרת הזה." : "רשימה קבועה עם מה שנמצא באתר, כי הכתיבה עם AI לא הצליחה.") + site;
  }
  const prepHTML = (p) => `<p class="meet__hint">${prepSource(p)}</p>${p ? PREP.map(([k, label]) => area(label, `data-prep="${k}"`, p[k])).join("") : ""}`;

  function meetingHTML(m, message) {
    const open = m.status === "draft" || m.status === "failed";
    return `
      <header class="sheet__head">
        <div><h2><bdi>${esc(m.brand_name)}</bdi></h2><p>${dayName(m.date)} בשעה ${esc(m.time)}, ${m.duration_min} דקות</p></div>
        <div class="sheet__acts"><button type="button" class="dash-btn sheet__bin" data-do="delete" aria-label="מחיקת הפגישה"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l.9 12.5h9.2L17.5 7M10.3 11v5M13.7 11v5"/></svg><span>מחיקה</span></button>
        <button type="button" class="sheet__close" data-do="close" aria-label="סגירה"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
      </header>
      <div class="sheet__scroll">
        <div class="detail__top">${statusPill(m)}<span class="meet__hint" role="status" data-saved>${esc(message || "")}</span></div>
        ${m.error ? `<p class="is-bad">${esc(m.error)}</p>` : ""}
        <dl class="facts">
          <div><dt>איש קשר</dt><dd>${esc(m.contact_name)}<bdi dir="ltr">${esc(m.contact_email)}</bdi></dd></div>
          ${m.site_domain ? `<div><dt>אתר</dt><dd><a href="https://${esc(m.site_domain)}" target="_blank" rel="noopener" dir="ltr">${esc(m.site_domain)}</a></dd></div>` : ""}
          ${m.extra_email ? `<div><dt>עותק נסתר</dt><dd><bdi dir="ltr">${esc(m.extra_email)}</bdi></dd></div>` : ""}
        </dl>
        <div class="detail__links">
          ${m.meet_link && m.status === "sent" ? link(m.meet_link, "כניסה ל-Meet", !isPast(m)) : ""}
          ${m.event_link && m.status !== "cancelled" ? link(m.event_link, "ביומן Google") : ""}
          ${open ? `<button class="dash-btn is-primary" type="button" data-do="edit">עריכה ושליחה</button>` : ""}
        </div>
        <section class="detail__part">
          <label class="note"><span>סוג הפגישה</span><select data-note="meeting_type"></select></label>
          ${area("מטרה", `data-note="purpose" maxlength="1000"`, m.purpose, "מה רוצים להשיג בפגישה")}
          ${area("דגשים", `data-note="highlights" maxlength="3000"`, m.highlights, "מה חשוב לזכור")}
          ${area("הערות", `data-note="notes" maxlength="10000"`, m.notes, "לפני הפגישה, במהלכה ואחריה")}
        </section>
        <section class="detail__part">
          <div class="agenda__head"><h3>הכנה לפגישה</h3><button class="dash-btn" type="button" data-do="prep">${m.prep ? "כתיבה מחדש" : "הכנה עם AI"}</button></div>
          <div data-prepbox>${prepHTML(m.prep)}</div>
        </section>
        <section class="detail__part detail__deck">
          <h3>מצגת לפגישה</h3>
          <p class="meet__hint" data-deck>הבקשה ל-Claude מועתקת, ו-Claude נפתח בלשונית חדשה. שום דבר לא נשלח לבד.</p>
          <button class="dash-btn is-primary" type="button" data-do="deck">הכנת מצגת</button>
        </section>
        <details class="detail__part"><summary>טקסט ההזמנה</summary><p class="detail__invite" dir="${m.lang === "en" ? "ltr" : "rtl"}"><b>${esc(m.subject)}</b>\n\n${esc(m.invite_text)}</p></details>
      </div>`;
  }
  function openMeeting(id, message) {
    const m = data.meetings.find((x) => x.id === id); if (!m) return;
    shown = m; pending = {};
    sheet.body.innerHTML = meetingHTML(m, message);
    const type = box("meeting_type"); fillTypes(type, m.meeting_type || "");
    if (!m.meeting_type) { type.insertAdjacentHTML("afterbegin", `<option value="">ללא סוג</option>`); type.value = ""; type.dataset.was = ""; }
    sheet.open(m.brand_name);
    sheet.body.querySelectorAll("textarea").forEach(grow);
  }
  function took(m) {
    if (shown?.id === m.id) shown = m;
    data.meetings = data.meetings.map((x) => x.id === m.id ? m : x);
    render(data); put("meetings", data);
  }

  /* Notes save themselves a moment after the typing stops, and before the sheet closes. */
  function changed(patch) { Object.assign(pending, patch); status("שומר…"); clearTimeout(timer); timer = setTimeout(() => flush().catch(() => {}), 800); }
  function flush() {
    clearTimeout(timer);
    const id = shown?.id, patch = pending; pending = {};
    if (!id || !Object.keys(patch).length) return saving;
    return (saving = saving.catch(() => {}).then(() => api(`/meetings/${id}/notes`, patch)).then(
      ({ meeting }) => { took(meeting); if (!Object.keys(pending).length) status("נשמר"); },
      (err) => { pending = { ...patch, ...pending }; status("לא נשמר: " + err.message, true); throw err; }));
  }
  const prepValues = () => Object.fromEntries(PREP.map(([k]) => [k, box(k, "data-prep")?.value.trim() || ""]));
  sheet.body.addEventListener("input", (e) => {
    const t = e.target;
    if (t.tagName === "TEXTAREA") grow(t);
    if (t.dataset.prep) changed({ prep: prepValues() });
    else if (t.dataset.note && t.tagName === "TEXTAREA") changed({ [t.dataset.note]: t.value });
  });
  sheet.body.addEventListener("change", (e) => {
    if (e.target.dataset.note === "meeting_type" && typeChanged(e.target, box("purpose"))) changed({ meeting_type: e.target.value, purpose: box("purpose").value });
  });
  document.addEventListener("visibilitychange", () => { if (document.hidden) flush().catch(() => {}); });
  sheet.beforeClose = async () => {
    try { await flush(); } catch { if (!confirm("השינויים האחרונים לא נשמרו. לסגור בכל זאת?")) return false; }
    pending = {}; shown = null; saving = Promise.resolve();
    return true;
  };

  /* The request for a deck. Our private notes and the contact's details stay out of it. */
  function deckPrompt(prep) {
    const v = (k) => box(k)?.value.trim(), m = shown, row = (label, text) => text ? `${label}: ${text}` : "";
    return [
      `בבקשה לבנות מצגת לפגישה של PEAR עם ${m.brand_name}.`, "",
      "PEAR הוא חדר מדידה וירטואלי שמוטמע באתר של חנות אופנה: הלקוחות רואים את הבגד על עצמם דרך המצלמה ומקבלים המלצת מידה לפני הקנייה.", "",
      row("מותג", m.brand_name), row("אתר", m.site_domain), row("סוג הפגישה", v("meeting_type")), row("מועד", `${dayName(m.date, { day: "numeric", month: "long", year: "numeric" })}, ${m.time}, ${m.duration_min} דקות`),
      row("מטרה", v("purpose")), row("דגשים", v("highlights")), "",
      ...(prep ? ["הכנה לפגישה:", prep, ""] : []),
      `המצגת: ${m.lang === "en" ? "באנגלית" : "בעברית"}, 8 עד 10 שקפים, מעט טקסט בכל שקף, מותאמת למותג ולמטרת הפגישה. השקף האחרון הוא הצעד הבא.`,
      "להסתמך רק על העובדות שכאן. מספר או עובדה שחסרים: לסמן שצריך להשלים, ולא להמציא. השאלות ומה שיש להביא הם בשבילנו, לא לשקפים.",
    ].filter((l, i, all) => l || all[i - 1]).join("\n");
  }
  const MAX_URL = 7000;                                             // a longer address may be refused; the clipboard has it all
  function deckUrl(prep) {
    const url = (text) => "https://claude.ai/new?q=" + encodeURIComponent(deckPrompt(text));
    let cut = prep, out = url(cut);
    while (out.length > MAX_URL && cut) { cut = cut.slice(0, Math.max(0, cut.length - 150)); out = url(cut && cut.trimEnd() + "… (המשך ההכנה בטקסט שהועתק)"); }
    return { url: out, whole: cut === prep };
  }

  const does = {
    close: () => sheet.close(),
    async edit() { const m = shown; if (await sheet.close()) { edit(data.meetings.find((x) => x.id === m.id)); compose(); } },
    async delete() {
      const m = shown, { id } = m, booked = m.calendar_of && m.status !== "cancelled";
      if (!confirm([`למחוק את הפגישה עם ${m.brand_name}?`, "",
        booked ? "היא תימחק גם מיומן Google, יחד עם ההערות וההכנה. אי אפשר לשחזר." : "ההערות וההכנה שלה יימחקו איתה. אי אפשר לשחזר.",
        ...(m.sent_at && !isPast(m) ? ["", `ההזמנה כבר נשלחה, ולא יוצאת הודעת ביטול. כדאי לעדכן את ${m.contact_name}.`] : [])].join("\n"))) return;
      clearTimeout(timer); pending = {}; await saving.catch(() => {}); pending = {};
      try { await api(`/meetings/${id}/delete`, {}); }
      catch (err) {
        if (err.data?.error !== "calendar_failed" || !confirm(`${err.message}\n\nלמחוק רק מהאדמין? האירוע יישאר ביומן Google, ואפשר למחוק אותו שם.`)) throw err;
        await api(`/meetings/${id}/delete`, { keep_event: true });
      }
      if (editing === id) edit(null);
      await sheet.close(); await load();
    },
    async prep() {
      const { id, prep } = shown, area = sheet.body.querySelector("[data-prepbox]");
      if (prep && !confirm("לכתוב את ההכנה מחדש? הטקסט הקיים יוחלף.")) return;
      await flush();
      area.classList.add("is-writing"); area.inert = true;
      if (!prep) area.innerHTML = `<p class="meet__hint">קורא את האתר וכותב…</p>${skeleton.blocks(3, "sk-item")}`;
      try {
        const { meeting } = await api(`/meetings/${id}/prep`, {});
        took(meeting);
      } finally {
        if (shown?.id === id) {
          area.classList.remove("is-writing"); area.inert = false;
          area.innerHTML = prepHTML(shown.prep); area.querySelectorAll("textarea").forEach(grow);
          sheet.body.querySelector('[data-do="prep"]').textContent = shown.prep ? "כתיבה מחדש" : "הכנה עם AI";
        }
      }
    },
    async deck() {
      const p = shown.prep && prepValues(), prep = p ? PREP.filter(([k]) => p[k]).map(([k, label]) => `${label}:\n${p[k]}`).join("\n\n") : "";
      const { url, whole } = deckUrl(prep), hint = sheet.body.querySelector("[data-deck]");
      const copied = await navigator.clipboard.writeText(deckPrompt(prep)).then(() => true, () => false);
      const tab = window.open(url, "_blank"); if (tab) tab.opener = null;
      hint.innerHTML = `${copied ? "הבקשה הועתקה." : "ההעתקה נחסמה בדפדפן."} ${tab ? "Claude נפתח בלשונית חדשה, והשליחה שם ידנית." : `<a href="${esc(url)}" target="_blank" rel="noopener">פתיחת Claude</a>`}${whole ? "" : copied ? " הטקסט ארוך, ולכן כדאי להדביק את הבקשה המלאה מההעתקה." : " הטקסט ארוך, ולכן ההכנה בקישור מקוצרת."}`;
    },
  };
  sheet.body.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-do]"); if (!btn || btn.disabled) return;
    btn.disabled = true;
    try { await does[btn.dataset.do](); } catch (err) { status(err.message, true); }
    btn.disabled = false;
  });

  const press = async (e) => {
    const btn = e.target.closest("[data-act]");
    if (!btn || btn.disabled) return;
    btn.disabled = true; btn.classList.add("is-busy");
    try { await actions[btn.dataset.act](btn); }
    catch (err) { say(err.message, true); el.msg.scrollIntoView({ block: "nearest" }); }
    btn.disabled = false; btn.classList.remove("is-busy");
  };
  root.addEventListener("click", press); form.addEventListener("click", press);
  f.meeting_type.addEventListener("change", () => typeChanged(f.meeting_type, f.purpose));
  el.form.addEventListener("submit", (e) => e.preventDefault());
  f.date.addEventListener("input", hours); f.time.addEventListener("input", hours);
  f.brand_name.addEventListener("input", () => {
    const b = brands.find((x) => x.name === f.brand_name.value);
    if (b?.allowed_domains?.[0]) f.site_domain.value = b.allowed_domains[0];
  });

  edit(null);
  /* A meeting picked on the home page opens as soon as the list has it. */
  let wanted = null;
  function openWanted() { if (wanted && data?.meetings.some((m) => m.id === wanted)) { const id = wanted; wanted = null; openMeeting(id); } }
  return {
    reveal(id) { wanted = id; },
    refresh: load,
    /* The "+" panel is opening: an untouched form takes the day that is picked, and the brands are fetched. */
    opened() {
      const untouched = !editing && !f.brand_name.value && !f.contact_name.value;
      if (untouched) edit(null);
      prefs().then((p) => { mine = p; usual(untouched && !f.brand_name.value); }, () => { /* no personal page yet: the form's own defaults */ });
      if (!brands.length) setBrands(get("brands") || []);
      if (!data) load();
      grow(f.purpose);
    },
    show() {
      const kept = !data && get("meetings");
      if (kept) render(kept);
      if (!brands.length) setBrands(get("brands") || []);
      openWanted(); load().then(() => { openWanted(); wanted = null; });
    },
  };
};
