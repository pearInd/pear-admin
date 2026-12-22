/* =============================================================================
   PEAR admin - the Brands room: window.PearBrands.open(root, { authedFetch, esc })
   -----------------------------------------------------------------------------
   One card per brand: key, embed snippet, allowed domains, monthly limit, on/off, rotate
   the key, usage for 30 days. Data: /api/admin/brands (lib/brands.js), super-admin only.
   ============================================================================= */
(function () {
  "use strict";
  const WIDGET_URL = "https://app.pear-ai.io/widget/pear-widget.js";
  const KINDS = {
    realtime: "מדידה חיה", photo_tryon: "מדידה על תמונה", body_estimate: "הערכת גוף מתמונה",
    classify_images: "סיווג תמונות", garment_category: "קטגוריית בגד", garment_box: "גבולות הבגד",
    garment_fit: "גזרת הבגד", classify_garment: "סיווג לפי שם",
  };
  const ERRORS = {
    bad_name: () => "צריך שם מותג, עד 80 תווים.",
    bad_domain: (d) => `הדומיין "${d}" לא תקין. כתבו דומיין של חנות, למשל fox.co.il.`,
    bad_limit: () => "המגבלה צריכה להיות מספר שלם, 0 ומעלה. ריק: ללא מגבלה.",
    missing_table: () => "הטבלאות עוד לא נוצרו במסד הנתונים (supabase_setup_v11.sql).",
    not_found: () => "המותג לא נמצא. רעננו את הדף.",
  };
  const num = (n) => Number(n || 0).toLocaleString("he-IL");
  const day = (d) => d.slice(8, 10) + "/" + d.slice(5, 7);
  const domainsOf = (text) => text.split(/[\s,;]+/).filter(Boolean);

  let root, authedFetch, esc, brands = [];

  async function api(method, path, body) {
    const res = await authedFetch("/api/admin/brands" + path, {
      method, cache: "no-store",
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => null);
    if (res.ok && data && data.ok) return data;
    const word = data && ERRORS[data.error];
    throw new Error(word ? word(data.detail || "") : "הפעולה נכשלה. נסו שוב.");
  }

  const snippet = (b) => `<script src="${WIDGET_URL}" data-pear-key="${b.public_key}"></` + "script>";

  function limitLine(b) {
    if (b.monthly_limit == null) return `${num(b.month_total)} קריאות החודש, ללא מגבלה`;
    return `${num(b.month_total)} מתוך ${num(b.monthly_limit)} קריאות החודש`;
  }

  function card(b) {
    const over = b.monthly_limit != null && b.month_total >= b.monthly_limit;
    return `
    <section class="card brand${b.active ? "" : " is-off"}" data-id="${esc(b.id)}" aria-label="${esc(b.name)}">
      <div class="brand__head">
        <h2 class="card__title">${esc(b.name)}</h2>
        <span class="brand__state">${b.active ? "פעיל" : "כבוי"}</span>
        <span class="brand__month${over ? " is-over" : ""}">${limitLine(b)}</span>
        <button type="button" class="dash-btn" data-act="toggle">${b.active ? "כיבוי" : "הפעלה"}</button>
      </div>
      ${b.shares_domain_with && b.shares_domain_with.length ? `<p class="brand__warn">דומיין משותף עם ${esc(b.shares_domain_with.join(", "))}: הטמעה בלי מפתח לא תזוהה שם, צריך את המפתח בקוד ההטמעה.</p>` : ""}
      ${b.allowed_domains.length ? "" : `<p class="brand__warn">אין דומיינים: אף אתר לא יזוהה כמותג הזה.</p>`}
      <div class="brand__field">
        <span class="brand__label">מפתח</span>
        <code class="brand__code" dir="ltr">${esc(b.public_key)}</code>
        <button type="button" class="dash-btn" data-act="copy-key">העתקה</button>
        <button type="button" class="dash-btn" data-act="rotate">החלפת מפתח</button>
      </div>
      <div class="brand__field">
        <span class="brand__label">קוד הטמעה</span>
        <code class="brand__code" dir="ltr">${esc(snippet(b))}</code>
        <button type="button" class="dash-btn" data-act="copy-snippet">העתקה</button>
      </div>
      <form class="brand__form" data-form="edit">
        <label class="brand__input brand__input--wide">דומיינים מורשים, אחד בשורה (כולל תתי-דומיינים)
          <textarea name="domains" dir="ltr" rows="${Math.max(2, b.allowed_domains.length)}" spellcheck="false">${esc(b.allowed_domains.join("\n"))}</textarea>
        </label>
        <label class="brand__input">מגבלה חודשית (ריק: ללא)
          <input name="limit" dir="ltr" inputmode="numeric" value="${b.monthly_limit == null ? "" : esc(b.monthly_limit)}">
        </label>
        <button type="submit" class="dash-btn">שמירה</button>
      </form>
      <p class="brand__msg" role="status"></p>
      <details class="brand__usage"><summary>שימוש ב-30 הימים האחרונים</summary><div data-usage></div></details>
    </section>`;
  }

  function usageHTML(u) {
    if (!u.total) return `<p class="empty">אין קריאות ב-30 הימים האחרונים.</p>`;
    const row = (label, total, by, tag) => `<tr><${tag}>${label}</${tag}>` + u.kinds.map((k) => `<td>${by[k] ? num(by[k]) : "-"}</td>`).join("") + `<td><b>${num(total)}</b></td></tr>`;
    return `<div class="table-scroll"><table class="data-table brand__table">
      <thead><tr><th>יום (UTC)</th>${u.kinds.map((k) => `<th>${esc(KINDS[k] || k)}</th>`).join("")}<th>סה"כ</th></tr></thead>
      <tbody>${row("<b>סה\"כ</b>", u.total, u.totals, "td")}${u.days.map((d) => row(day(d.day), d.total, d.byKind, "td")).join("")}</tbody>
    </table></div>`;
  }

  function say(el, text, bad) {
    const m = el && el.querySelector(".brand__msg");
    if (m) { m.textContent = text; m.classList.toggle("is-bad", !!bad); }
  }

  function replace(fresh) {
    const old = brands.find((b) => b.id === fresh.id) || {};
    Object.assign(old, fresh);
    const el = root.querySelector(`.brand[data-id="${CSS.escape(fresh.id)}"]`);
    if (el) el.outerHTML = card(old);
    return root.querySelector(`.brand[data-id="${CSS.escape(fresh.id)}"]`);
  }

  async function copy(text, btn) {
    try { await navigator.clipboard.writeText(text); btn.textContent = "הועתק"; }
    catch { btn.textContent = "ההעתקה נכשלה"; }
    setTimeout(() => { btn.textContent = "העתקה"; }, 1600);
  }

  async function onClick(e) {
    const btn = e.target.closest("[data-act]"), el = btn && btn.closest(".brand");
    const b = el && brands.find((x) => x.id === el.dataset.id);
    if (!b) return;
    const act = btn.dataset.act;
    if (act === "copy-key") return copy(b.public_key, btn);
    if (act === "copy-snippet") return copy(snippet(b), btn);
    if (act === "rotate" && !confirm(`להחליף את המפתח של ${b.name}?\nהמפתח הישן יפסיק לעבוד, וצריך לעדכן את קוד ההטמעה בחנות.`)) return;
    if (act === "toggle" && b.active && !confirm(`לכבות את ${b.name}?\nכשהאכיפה פועלת, חדר המדידה יפסיק לעבוד בחנות תוך כחצי דקה.`)) return;
    btn.disabled = true;
    try {
      const { brand } = act === "rotate" ? await api("POST", `/${b.id}/rotate-key`) : await api("PATCH", `/${b.id}`, { active: !b.active });
      say(replace(brand), act === "rotate" ? "המפתח הוחלף. עדכנו את קוד ההטמעה בחנות." : brand.active ? "המותג הופעל." : "המותג כובה.");
    } catch (err) { btn.disabled = false; say(el, err.message, true); }
  }

  async function onSubmit(e) {
    e.preventDefault();
    const form = e.target, button = form.querySelector("[type=submit]"), el = form.closest(".card");
    const limit = form.elements.limit.value.trim();
    const body = { allowed_domains: domainsOf(form.elements.domains.value), monthly_limit: limit === "" ? null : Number(limit) };
    if (Number.isNaN(body.monthly_limit)) return say(el, ERRORS.bad_limit(), true);
    button.disabled = true;
    try {
      if (form.dataset.form === "create") {
        const { brand } = await api("POST", "", { name: form.elements.name.value, ...body });
        await load();
        say(root.querySelector(`.brand[data-id="${CSS.escape(brand.id)}"]`), "המותג נוצר. העתיקו את קוד ההטמעה לחנות.");
      } else {
        const id = el.dataset.id;
        await api("PATCH", `/${id}`, body);
        await load();   // the shared-domain notes of other brands may have changed too
        say(root.querySelector(`.brand[data-id="${CSS.escape(id)}"]`), "נשמר.");
      }
    } catch (err) { button.disabled = false; say(el, err.message, true); }
  }

  async function onToggle(e) {
    const d = e.target, box = d.open && d.querySelector && d.querySelector("[data-usage]");
    if (!box) return;
    box.innerHTML = `<p class="empty">טוען…</p>`;
    try { box.innerHTML = usageHTML(await api("GET", `/${d.closest(".brand").dataset.id}/usage`)); }
    catch (err) { box.innerHTML = `<p class="empty">${esc(err.message)}</p>`; }
  }

  async function load() {
    let data;
    try { data = await api("GET", ""); }
    catch (err) { root.innerHTML = `<section class="card"><p class="empty">${esc(err.message)}</p></section>`; return; }
    if (data.missingTable) {
      root.innerHTML = `<section class="card"><p class="empty">הטבלאות brands ו-brand_usage עוד לא נוצרו במסד הנתונים. מריצים את supabase_setup_v11.sql בפרויקט ה-APP ב-Supabase ומרעננים.</p></section>`;
      return;
    }
    brands = data.brands;
    root.innerHTML = `
    <section class="card">
      <h2 class="card__title">מותג חדש</h2>
      <form class="brand__form" data-form="create">
        <label class="brand__input">שם<input name="name" maxlength="80" required></label>
        <label class="brand__input brand__input--wide">דומיינים מורשים, אחד בשורה
          <textarea name="domains" dir="ltr" rows="2" placeholder="fox.co.il" spellcheck="false"></textarea></label>
        <label class="brand__input">מגבלה חודשית (ריק: ללא)<input name="limit" dir="ltr" inputmode="numeric"></label>
        <button type="submit" class="dash-btn">יצירה</button>
      </form>
      <p class="brand__msg" role="status"></p>
      <p class="brand__note">המגבלה סופרת את כל סוגי הקריאות יחד, לפי חודש קלנדרי (UTC). חסימה בפועל קורית רק כש-BRAND_ENFORCE=on בפרויקט Pear.</p>
    </section>` + (brands.length ? brands.map(card).join("") : `<section class="card"><p class="empty">עדיין אין מותגים.</p></section>`);
  }

  function open(el, ctx) {
    ({ authedFetch, esc } = ctx);
    if (root !== el) {
      root = el;
      root.addEventListener("click", onClick);
      root.addEventListener("submit", onSubmit);
      root.addEventListener("toggle", onToggle, true);   // toggle does not bubble
    }
    return load();
  }

  window.PearBrands = { open };
})();
