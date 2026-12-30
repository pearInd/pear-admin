/* =============================================================================
   PEAR · Admin - the "Meetings" room (/api/admin/meetings, lib/meetings.js)
   "Prepare" only writes text. "Save" keeps a draft. Mail leaves on "Send" alone, after a
   confirmation that names who gets it.
   ============================================================================= */
window.PearMeetings = (root, { api, esc, skeleton, get, put }) => {
  const STATUS = { draft: "טיוטה", sending: "בשליחה", sent: "נשלחה", failed: "השליחה נכשלה", cancelled: "בוטלה" };
  const GOOGLE = {
    connected: "Google חובר.", unconfigured: "חסרים GOOGLE_CLIENT_ID ו-GOOGLE_CLIENT_SECRET בשרת.",
    expired: "החיבור לא הושלם בזמן. אפשר לנסות שוב.", denied: "החיבור בוטל במסך של Google.",
    no_permission: "לא ניתנה הרשאה ליומן. יש לחבר שוב ולסמן את ההרשאה במסך של Google.",
    api_disabled: "Google Calendar API לא מופעל בפרויקט ה-Google Cloud.", no_table: "יש להריץ קודם את supabase_setup_v20.sql.",
    failed: "החיבור ל-Google נכשל. אפשר לנסות שוב.",
  };
  const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jerusalem" });

  root.innerHTML = `
    <section class="card google" data-el="google">${skeleton.blocks(1)}</section>
    <section class="card">
      <h2 class="card__title" data-el="heading">פגישה חדשה</h2>
      <form class="meet" data-el="form" novalidate>
        <label class="brand-field"><span>מותג (בחירה או הקלדה)</span><input name="brand_name" list="meetBrands" maxlength="80" autocomplete="off"></label>
        <datalist id="meetBrands"></datalist>
        <label class="brand-field"><span>כתובת האתר</span><input name="site_domain" dir="ltr" inputmode="url" autocapitalize="off" autocomplete="off" placeholder="fox.co.il"></label>
        <label class="brand-field"><span>שם איש הקשר</span><input name="contact_name" maxlength="80" autocomplete="off"></label>
        <label class="brand-field"><span>אימייל איש הקשר</span><input name="contact_email" type="email" dir="ltr" autocomplete="off"></label>
        <label class="brand-field"><span>תאריך</span><input name="date" type="date" min="${today()}"></label>
        <label class="brand-field"><span>שעה (שעון ישראל)</span><input name="time" type="time" step="300"></label>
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
        <button class="dash-btn meet__wide" type="button" data-act="reset" data-el="reset" hidden>סגירה ומעבר לפגישה חדשה</button>
        <p class="brand-msg meet__wide" role="status" data-el="msg"></p>
      </form>
    </section>
    <section class="card">
      <h2 class="card__title">כל הפגישות</h2>
      <div class="meet-list" data-el="list">${skeleton.blocks(3, "sk-meet")}</div>
    </section>`;
  const el = Object.fromEntries([...root.querySelectorAll("[data-el]")].map((e) => [e.dataset.el, e]));
  const f = el.form.elements;

  let data = null, brands = [], editing = null, written = "", notice = "";
  const seen = {};
  const draw = (name, html) => { if (seen[name] !== html) { seen[name] = html; el[name].innerHTML = html; } };
  const say = (text, bad) => { el.msg.textContent = text; el.msg.classList.toggle("is-bad", !!bad); };

  /* ── drawing ── */
  function google(g) {
    const state = g.connected ? `היומן מחובר: <bdi>${esc(g.email)}</bdi>` : "היומן עדיין לא מחובר";
    const help = !g.configured ? `${GOOGLE.unconfigured} כתובת ההפניה שיש לרשום ב-Google: <bdi dir="ltr">${esc(g.redirect_uri)}</bdi>`
      : g.connected ? "האירוע וקישור ה-Meet נוצרים ביומן הזה. ההזמנה יוצאת במייל מ-yair@pear-ai.io, עם העתק לאיתי."
      : "יש להתחבר עם חשבון ה-Google שבו מנוהל היומן. הכתובת הזאת לא מוצגת ללקוח.";
    return `<span class="google__dot${g.connected ? " is-on" : ""}" aria-hidden="true"></span>
      <div><b>${state}</b><p>${help}</p>${notice ? `<p class="google__notice">${esc(notice)}</p>` : ""}</div>
      ${g.configured ? `<button class="dash-btn${g.connected ? "" : " is-primary"}" type="button" data-act="connect">${g.connected ? "חיבור מחדש" : "חיבור Google"}</button>` : ""}`;
  }

  function item(m) {
    const [y, mo, d] = m.date.split("-"), open = m.status === "draft" || m.status === "failed";
    const past = m.status === "sent" && Date.parse(m.starts_at) + m.duration_min * 60_000 < Date.now();
    return `<article class="meet-item" data-id="${esc(m.id)}">
      <div class="meet-item__date"><b>${+d}</b><span>${+mo}.${y.slice(2)}</span></div>
      <div class="meet-item__main">
        <h3>${esc(m.brand_name)}</h3>
        <p>${esc(m.contact_name)} · <bdi>${esc(m.contact_email)}</bdi></p>
        <p>${esc(m.time)}, ${m.duration_min} דקות</p>
        ${m.error ? `<p class="is-bad">${esc(m.error)}</p>` : ""}
      </div>
      <span class="pill pill--${m.status}">${past ? "הסתיימה" : STATUS[m.status]}</span>
      <div class="meet-item__actions">
        ${open ? `<button class="dash-btn" type="button" data-act="edit">עריכה ושליחה</button>` : ""}
        ${m.status === "draft" ? `<button class="dash-btn" type="button" data-act="delete">מחיקה</button>` : ""}
        ${m.status === "sent" && m.meet_link ? `<a class="dash-btn" href="${esc(m.meet_link)}" target="_blank" rel="noopener">כניסה ל-Meet</a>` : ""}
        ${m.event_link && m.status !== "cancelled" ? `<a class="dash-btn" href="${esc(m.event_link)}" target="_blank" rel="noopener">ביומן</a>` : ""}
      </div></article>`;
  }

  function render(d) {
    data = d;
    draw("google", google(d.google));
    draw("list", d.meetings.length ? d.meetings.map(item).join("") : `<p class="empty">עדיין אין פגישות.</p>`);
  }
  function setBrands(list) {
    brands = list;
    root.querySelector("#meetBrands").innerHTML = list.map((b) => `<option value="${esc(b.name)}">`).join("");
  }

  /* ── loading ── */
  async function load() {
    api("/brands?_=" + Date.now()).then((r) => setBrands(r.brands)).catch(() => {});
    try {
      const d = await api("/meetings?_=" + Date.now());
      render(d); put("meetings", d);
    } catch (err) {
      if (!data) { draw("google", `<p class="is-bad">${esc(err.message)}</p>`); draw("list", ""); }
      else say(err.message, true);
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
      for (const k of ["brand_name", "site_domain", "contact_name", "contact_email", "extra_email", "date", "time", "duration_min", "lang", "subject", "invite_text"]) f[k].value = m[k] ?? "";
    }
    written = "";
    el.heading.textContent = m ? `פגישה עם ${m.brand_name}` : "פגישה חדשה";
    el.reset.hidden = !m; el.source.textContent = "";
    showText(!!m); say("");
  }

  async function save() {
    const { meeting } = await api("/meetings" + (editing ? "/" + editing : ""), values());
    editing = meeting.id; el.reset.hidden = false;
    return meeting;
  }

  const actions = {
    async connect() { location.href = (await api("/google/connect", {})).url; },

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

    async save() { await save(); say("הטיוטה נשמרה. לא נשלח כלום."); await load(); },

    async send() {
      const v = values();
      if (!data?.google.connected) throw new Error("יש לחבר את Google לפני השליחה.");
      const m = await save();
      const extra = m.extra_email ? `\nועותק נסתר אל ${m.extra_email}` : "";
      const [y, mo, d] = m.date.split("-");
      if (!confirm(`לשלוח את ההזמנה?\n\n${v.contact_name}, ${m.contact_email}\nעם העתק אל itai@pear-ai.io${extra}\n\n${+d}.${+mo}.${y} בשעה ${m.time}, ${m.duration_min} דקות`)) { say("נשמר כטיוטה. לא נשלח כלום."); return load(); }
      say("שולח…");
      try { await api(`/meetings/${m.id}/send`, {}); }
      catch (err) { await load(); throw err; }
      edit(null); say("ההזמנה נשלחה."); await load();
    },

    reset() { edit(null); },
    edit(card) { edit(data.meetings.find((m) => m.id === card.dataset.id)); el.heading.scrollIntoView({ block: "center" }); },
    async delete(card) {
      if (!confirm("למחוק את הטיוטה?")) return;
      await api(`/meetings/${card.dataset.id}/delete`, {});
      if (editing === card.dataset.id) edit(null);
      await load();
    },
  };

  root.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-act]");
    if (!btn || btn.disabled) return;
    btn.disabled = true; btn.classList.add("is-busy");
    try { await actions[btn.dataset.act](btn.closest(".meet-item")); }
    catch (err) { say(err.message, true); el.msg.scrollIntoView({ block: "nearest" }); }
    btn.disabled = false; btn.classList.remove("is-busy");
  });
  el.form.addEventListener("submit", (e) => e.preventDefault());
  f.brand_name.addEventListener("input", () => {
    const b = brands.find((x) => x.name === f.brand_name.value);
    if (b?.allowed_domains?.[0]) f.site_domain.value = b.allowed_domains[0];
  });

  return {
    refresh: load,
    show() {
      const back = new URLSearchParams(location.search).get("google");
      if (back) { notice = GOOGLE[back] || GOOGLE.failed; history.replaceState(null, "", location.pathname + "#meetings"); }
      const kept = !data && get("meetings");
      if (kept) render(kept);
      if (!brands.length) setBrands(get("brands") || []);
      load();
    },
  };
};
