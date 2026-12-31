/* =============================================================================
   PEAR · Admin - the personal page
   The signed-in admin's own details and own Google account; the server knows no other way to ask.
   Nothing here is kept in the browser's storage, unlike the shared rooms. Fields save themselves.
   ============================================================================= */
window.PearProfile = (root, { api, esc, skeleton, onName, push, widget }) => {
  const NOTICE = {
    connected: ["Google חובר. אפשר לשלוח הזמנות לפגישות מהיומן שלך."],
    unconfigured: ["ההגדרה החד-פעמית של Google עוד לא הושלמה.", 1],
    expired: ["החיבור לא הושלם בזמן, או שהוא התחיל בדפדפן אחר. אפשר לנסות שוב.", 1],
    denied: ["החיבור בוטל במסך של Google.", 1],
    no_permission: ["לא ניתנה הרשאה ליומן. יש להמשיך שוב עם Google ולסמן את ההרשאה ליומן.", 1],
    api_disabled: ["Google Calendar API לא מופעל בפרויקט ה-Google Cloud.", 1],
    no_table: ["יש להריץ קודם את supabase_setup_v22.sql ב-Supabase.", 1],
    failed: ["החיבור ל-Google נכשל. אפשר לנסות שוב.", 1],
  };
  const DAYS = ["א׳", "ב׳", "ג׳", "ד׳", "ה׳", "ו׳", "ש׳"], DAY_NAMES = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];
  const G = `<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>`;
  const input = (name, label, attrs = "") => `<label class="brand-field"><span>${label}</span><input name="${name}" autocomplete="off" ${attrs}></label>`;
  const area = (name, label, place, max) => `<label class="brand-field meet__wide"><span>${label}</span><textarea name="${name}" rows="2" maxlength="${max}" placeholder="${place}"></textarea></label>`;

  root.innerHTML = `
    <header class="hello me-head"><h2>העמוד של <bdi data-el="title"></bdi></h2><p><bdi dir="ltr" data-el="email"></bdi></p>
      <p>רק החשבון הזה יכול לפתוח את העמוד. מנהלים אחרים באדמין לא רואים את הפרטים.</p></header>
    <section class="card me-google" data-el="google">${skeleton.blocks(1)}</section>
    <section class="card push" data-el="push"></section>
    <section class="card push" data-el="widget"></section>
    <form class="me-form" data-el="form" novalidate hidden>
      <section class="card"><h2 class="card__title">הפרטים שלי</h2><div class="meet">
        <label class="brand-field"><span>איך לקרוא לי באדמין</span><input name="name" maxlength="40" autocomplete="off"></label>
        ${input("full_name", "שם מלא", 'maxlength="80"')}
        ${input("birthday", "תאריך יום הולדת", 'type="date"')}
        ${input("role", "התפקיד שלי ב-PEAR", 'maxlength="80"')}
        ${input("phone", "טלפון", 'type="tel" dir="ltr" maxlength="30"')}
        ${input("personal_email", "אימייל פרטי", 'type="email" dir="ltr" maxlength="254"')}
        ${input("city", "עיר מגורים", 'maxlength="60"')}
        ${input("linkedin", "קישור ל-LinkedIn", 'dir="ltr" inputmode="url" autocapitalize="off" maxlength="200" placeholder="linkedin.com/in/…"')}
        <label class="brand-field meet__wide"><span>איש קשר לחירום (שם וטלפון)</span><input name="emergency" maxlength="120" autocomplete="off"></label>
      </div></section>
      <section class="card"><h2 class="card__title">שעות עבודה ופגישות</h2><div class="meet">
        <fieldset class="brand-field meet__wide me-days"><legend>ימי עבודה</legend><div>${DAYS.map((d, i) => `<button type="button" class="chip" data-day="${i}" aria-label="יום ${DAY_NAMES[i]}" aria-pressed="false">${d}</button>`).join("")}</div></fieldset>
        ${input("work_from", "משעה", 'type="time" step="900"')}
        ${input("work_to", "עד שעה", 'type="time" step="900"')}
        <label class="brand-field"><span>משך רגיל של פגישה</span><select name="meeting_duration"><option value="">לא נבחר</option><option value="15">15 דקות</option><option value="30">30 דקות</option><option value="45">45 דקות</option><option value="60">שעה</option><option value="90">שעה וחצי</option></select></label>
        <label class="brand-field"><span>שפה רגילה של הזמנות</span><select name="meeting_lang"><option value="">לא נבחרה</option><option value="he">עברית</option><option value="en">English</option></select></label>
        <p class="meet__hint meet__wide">פגישה חדשה תיפתח עם המשך והשפה האלה, ותופיע הערה אם השעה מחוץ לשעות העבודה.</p>
        ${area("areas", "תחומי האחריות שלי", "למשל: מכירות, פיתוח, מדיה", 500)}
      </div></section>
      <section class="card"><h2 class="card__title">הערות פרטיות</h2><div class="meet">${area("notes", "כל דבר שכדאי לזכור", "קישורים, רעיונות, דברים לבדוק", 5000)}</div></section>
    </form>
    <p class="me-saved" role="status" data-el="saved"></p>`;
  const el = Object.fromEntries([...root.querySelectorAll("[data-el]")].map((e) => [e.dataset.el, e]));
  const f = el.form.elements, fields = [...el.form.querySelectorAll("[name]")];
  let data = null, notice = null, days = [], pending = {}, timer = 0, saving = Promise.resolve();

  const grow = (t) => { t.style.height = "auto"; if (t.scrollHeight) t.style.height = t.scrollHeight + 2 + "px"; };
  const say = (text, bad) => { el.saved.textContent = text; el.saved.classList.toggle("is-on", !!text); el.saved.classList.toggle("is-bad", !!bad); };

  /* ── Google ── */
  function google() {
    const g = data.google, text = notice && `<p class="me-notice${notice[1] ? " is-bad" : ""}" role="status">${notice[0]}</p>`;
    const button = (label) => `<button type="button" class="g-btn" data-act="connect"${g.configured ? "" : " disabled"}>${G}<span>${label}</span></button>`;
    el.google.innerHTML = g.connected ? `
      <div><h2 class="card__title">Google מחובר</h2><p><bdi dir="ltr">${esc(g.email)}</bdi></p>
        <p>פגישות ששולחים מהחשבון הזה נכנסות ליומן בשם PEAR ב-Google Calendar שלך, עם קישור Meet.</p>${text || ""}</div>
      <div class="me-google__do">${button("חיבור חשבון אחר")}<button type="button" class="dash-btn" data-act="disconnect">ניתוק</button></div>` : `
      <div><h2 class="card__title">חיבור Google</h2><p>אישור אחד יוצר בחשבון שלך יומן בשם PEAR, ואליו נכנסות הפגישות עם קישור Meet. אין גישה ליומנים האחרים שלך, למיילים או לקבצים.</p>${text || ""}
        ${g.configured ? "" : `<details class="me-setup"><summary>חסרה הגדרה חד-פעמית, לשני המנהלים יחד</summary><ol>
          <li>להפעיל את <a href="https://console.cloud.google.com/apis/library/calendar-json.googleapis.com" target="_blank" rel="noopener">Google Calendar API</a>.</li>
          <li>ב-<a href="https://console.cloud.google.com/auth/clients" target="_blank" rel="noopener">Google Cloud</a> ליצור Client מסוג Web application, עם כתובת ההפניה: <bdi dir="ltr">${esc(g.redirect_uri)}</bdi></li>
          <li>להוסיף ב-Vercel את <bdi dir="ltr">GOOGLE_CLIENT_ID</bdi> ואת <bdi dir="ltr">GOOGLE_CLIENT_SECRET</bdi>, ולפרוס מחדש.</li></ol></details>`}</div>
      <div class="me-google__do">${button("המשך עם Google")}</div>`;
  }

  /* ── the form ── */
  function fill() {
    const d = data.details;
    for (const i of fields) if (i !== document.activeElement && !(i.name in pending)) i.value = i.name === "name" ? data.name : d[i.name] ?? "";
    if (!("work_days" in pending)) days = d.work_days || [];
    paintDays(); el.form.querySelectorAll("textarea").forEach(grow);
  }
  const paintDays = () => el.form.querySelectorAll("[data-day]").forEach((b) => b.setAttribute("aria-pressed", String(days.includes(+b.dataset.day))));
  function render() {
    el.title.textContent = data.name; el.email.textContent = data.email;
    google(); el.form.hidden = false; fill();
  }

  /* One save at a time. What failed stays pending and goes again with the next change. */
  function flush() {
    clearTimeout(timer);
    return saving = saving.then(async () => {
      const { name, ...patch } = pending; pending = {};
      if (name === undefined && !Object.keys(patch).length) return;
      say("שומר…");
      let bad = "";
      if (name !== undefined) {
        try { data.name = (await api("/home/name", { name })).name; el.title.textContent = data.name; onName?.(); }
        catch (err) { bad = err.message; if (!("name" in pending)) pending.name = name; }
      }
      if (Object.keys(patch).length) {
        try { data.details = (await api("/profile", patch)).details; }
        catch (err) { bad = err.message; pending = { ...patch, ...pending }; }
      }
      say(bad ? `לא נשמר: ${bad}` : "נשמר", !!bad);
      if (!bad) setTimeout(() => { if (el.saved.textContent === "נשמר") say(""); }, 1800);
    });
  }
  function changed(name, value, wait) { pending[name] = value; clearTimeout(timer); if (wait) timer = setTimeout(flush, wait); else flush(); }
  el.form.addEventListener("submit", (e) => e.preventDefault());
  /* Free text saves in a pause of the typing; a phone, an address or a date only once it is whole. */
  el.form.addEventListener("input", (e) => { if (e.target.tagName === "TEXTAREA") { grow(e.target); changed(e.target.name, e.target.value, 900); } });
  el.form.addEventListener("change", (e) => { if (e.target.name) changed(e.target.name, e.target.value); });

  const actions = {
    async connect() { await flush(); location.href = (await api("/google/connect", {})).url; },
    async disconnect() {
      if (!confirm("לנתק את Google? הזמנות חדשות לא יישלחו עד לחיבור מחדש. פגישות שכבר ביומן יישארו.")) return;
      data.google = (await api("/google/disconnect", {})).google; notice = ["Google נותק."]; google();
    },
  };
  root.addEventListener("click", async (e) => {
    const day = e.target.closest("[data-day]"), btn = e.target.closest("[data-act]");
    if (day) { const n = +day.dataset.day; days = days.includes(n) ? days.filter((d) => d !== n) : [...days, n].sort(); paintDays(); return changed("work_days", days, 500); }
    if (!btn || btn.disabled) return;
    btn.disabled = true; btn.classList.add("is-busy");
    try { await actions[btn.dataset.act](); } catch (err) { notice = [esc(err.message), 1]; google(); }
    btn.disabled = false; btn.classList.remove("is-busy");
  });

  async function load() {
    try {
      const d = await api("/profile?_=" + Date.now());
      data = d; render();
    } catch (err) { if (!data) el.google.innerHTML = `<p class="is-bad" role="alert">${esc(err.message)}</p>`; else say(err.message, true); }
  }
  return {
    refresh: load,
    /* The new-meeting form asks for the usual length, language and hours. */
    async prefs() { if (!data) data = await api("/profile"); return data.details; },
    show() {
      const back = new URLSearchParams(location.search).get("google");
      notice = back ? NOTICE[back] || NOTICE.failed : null;
      if (back) history.replaceState(null, "", location.pathname + "#profile");
      if (data) render();
      push?.card(el.push); el.push.hidden = !push;
      widget?.card(el.widget); el.widget.hidden = !widget;
      load();
    },
    leave() { flush(); },
  };
};
