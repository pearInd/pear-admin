/* The people room: who may enter the admin besides its owners, and what each of them sees.
   Owners only. The server (lib/people.js) decides; this screen only edits its list. */
window.PearPeople = (root, { api, esc, skeleton, get, put, form, compose, closeCreate }) => {
  const ROOMS = { tasks: ["משימות", "רק משימות שלהם"], meetings: ["פגישות", "כל היומן וההערות"], outreach: ["אאוטריץ׳", "כל אנשי הקשר"], analytics: ["נתונים", "המדידות של כל החנויות"] };
  const ROLES = ["מכירות", "שיווק ומדיה", "עיצוב", "פיתוח", "תמיכה", "ייעוץ"];
  let data = null, editing = null, busy = false, drawn = "";
  root.innerHTML = `<section class="card"><h2 class="card__title">מי נכנס לאדמין</h2>
      <p class="meet__hint">כל מי שברשימה חייב גם סיסמה וגם פנים או טביעת אצבע. כשמישהו מהם נכנס, נשלח מייל לבעלי הגישה המלאה.</p>
      <p class="is-bad" role="alert" data-el="error" hidden></p><p class="meet__hint" role="status" data-el="said"></p>
      <ul class="people" data-el="list"><li>${skeleton.blocks(3, "sk-item")}</li></ul></section>`;
  const el = Object.fromEntries([...root.querySelectorAll("[data-el]")].map((e) => [e.dataset.el, e]));
  const fail = (text) => { el.error.textContent = text || ""; el.error.hidden = !text; };
  const brandOf = (id) => data.brands.find((b) => b.id === id)?.name;
  const when = (at) => new Date(at).toLocaleString("he-IL", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jerusalem" });
  const seesOf = (p) => p.kind === "brand" ? (brandOf(p.brand_id) ? `רק הנתונים של ${brandOf(p.brand_id)}` : "המותג נמחק, אין גישה") : p.access.map((r) => ROOMS[r]?.[0]).filter(Boolean).join(", ");

  function rowHTML(p) {
    return `<li class="person${p.active ? "" : " is-off"}" data-email="${esc(p.email)}">
      <div class="person__who"><b><bdi>${esc(p.name)}</bdi></b>${p.role ? `<span><bdi>${esc(p.role)}</bdi></span>` : ""}<span dir="ltr">${esc(p.email)}</span></div>
      <div class="person__sees"><b>${esc(seesOf(p))}</b><span>${p.active ? p.last_at ? `כניסה אחרונה: ${when(p.last_at)}` : "עוד לא היתה כניסה" : "הגישה מושהית"}</span></div>
      <div class="person__do"><button type="button" class="dash-btn" data-do="edit">עריכה</button>
        ${p.active ? `<button type="button" class="dash-btn" data-do="invite">העתקת הסבר כניסה</button>` : ""}
        <button type="button" class="dash-btn" data-do="pause">${p.active ? "השהיה" : "החזרת הגישה"}</button>
        <button type="button" class="dash-btn" data-do="remove">הסרה</button></div></li>`;
  }
  function render() {
    if (!data) return;
    const html = data.people.map(rowHTML).join("") + (data.people.length ? "" : `<li class="empty">עוד לא נוסף אף אחד. מוסיפים בכפתור הפלוס.</li>`)
      + data.owners.map((e) => `<li class="person"><div class="person__who"><b dir="ltr">${esc(e)}</b></div><div class="person__sees"><b>גישה מלאה</b><span>מוגדר בשרת</span></div></li>`).join("");
    if (html !== drawn) el.list.innerHTML = drawn = html;
  }
  async function load() {
    try { data = await api("/people?_=" + Date.now()); fail(""); put("people", data); }
    catch (err) { fail(err.message); if (!data) el.list.innerHTML = drawn = ""; }
    render();
  }
  function took(person) {
    const old = data.people.find((p) => p.email === person.email);
    data.people = old ? data.people.map((p) => p === old ? { ...p, ...person } : p) : [...data.people, person];
    put("people", data); render();
  }

  /* What the owner pastes to the person themselves. Nothing is sent from here. */
  const invite = (p) => [`היי ${p.name}, נפתחה לך גישה לאדמין של PEAR.`, "", `1. נכנסים אל https://admin.pear-ai.io ולוחצים "כניסה ראשונה או שכחת סיסמה".`,
    `2. כותבים את המייל ${p.email} ובוחרים סיסמה עם הקוד שמגיע אליו.`, "3. מתחברים, ורושמים את המכשיר עם פנים או טביעת אצבע."].join("\n");

  el.list.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-do]"), p = btn && data.people.find((x) => x.email === btn.closest("[data-email]").dataset.email);
    if (!p) return;
    const what = btn.dataset.do;
    if (what === "edit") { editing = p; return compose(); }
    if (what === "invite") {
      try { await navigator.clipboard.writeText(invite(p)); el.said.textContent = `ההסבר ל${p.name} הועתק. אפשר להדביק אותו בוואטסאפ או במייל.`; } catch { fail("הדפדפן לא מאפשר להעתיק."); }
      return;
    }
    if (what === "remove" && !confirm(`להסיר את ${p.name}? הגישה תיסגר מיד.`)) return;
    btn.disabled = true; fail("");
    try {
      if (what === "remove") { await api("/people/delete", { email: p.email }); data.people = data.people.filter((x) => x !== p); put("people", data); render(); }
      else took((await api("/people/save", { ...p, active: !p.active })).person);
    } catch (err) { fail(err.message); btn.disabled = false; }
  });

  /* ── the form: a new person, or one from the list ── */
  function drawForm(p) {
    const v = p || { kind: "brand", access: ["tasks"], email: "", name: "", role: "" };
    const pick = (type, name, value, on, label, sub) => `<label class="pick"><input type="${type}" name="${name}" value="${esc(value)}"${on ? " checked" : ""}><span>${esc(label)}${sub ? `<small>${esc(sub)}</small>` : ""}</span></label>`;
    form.innerHTML = `<h2 class="card__title">${p ? `עריכה: <bdi>${esc(p.name)}</bdi>` : "אדם חדש"}</h2><form class="task-form person-form" novalidate>
      <label class="note"><span>מייל</span><input name="email" type="email" dir="ltr" autocomplete="off" maxlength="254" value="${esc(v.email)}"${p ? " readonly" : ""}></label>
      <div class="note-grid"><label class="note"><span>שם</span><input name="name" maxlength="60" autocomplete="off" value="${esc(v.name)}"></label>
        <label class="note"><span>תפקיד</span><input name="role" maxlength="60" autocomplete="off" list="personRoles" value="${esc(v.role || "")}"><datalist id="personRoles">${ROLES.map((r) => `<option value="${r}">`).join("")}</datalist></label></div>
      <fieldset class="note note--who"><legend>מאיפה</legend><div>${pick("radio", "kind", "brand", v.kind === "brand", "ממותג")}${pick("radio", "kind", "team", v.kind === "team", "מהצוות שלנו")}</div></fieldset>
      <div data-kind="brand">${data.brands.length ? `<label class="note"><span>איזה מותג</span><select name="brand_id"><option value="">בחירה</option>${data.brands.map((b) => `<option value="${esc(b.id)}"${b.id === v.brand_id ? " selected" : ""}>${esc(b.name)}</option>`).join("")}</select></label>` : `<p class="is-bad">אין עדיין מותגים. קודם מוסיפים מותג.</p>`}
        <p class="meet__hint">יראו רק את המדידות, המידות, ההתלבטויות וההוספות לסל של המותג הזה, בלי אפשרות לשנות או למחוק.</p></div>
      <fieldset class="note note--who" data-kind="team"><legend>מה פתוח</legend><div>${Object.entries(ROOMS).map(([k, [l, s]]) => pick("checkbox", "access", k, v.access.includes(k), l, s)).join("")}</div></fieldset>
      <button class="dash-btn is-primary" type="submit">${p ? "שמירה" : "הוספה"}</button><p class="brand-msg is-bad" role="alert"></p></form>`;
    kinds();
  }
  const kinds = () => { const k = form.querySelector("[name=kind]:checked").value; form.querySelectorAll("[data-kind]").forEach((n) => { n.hidden = n.dataset.kind !== k; }); };
  form.addEventListener("change", (e) => { if (e.target.name === "kind") kinds(); });
  form.addEventListener("submit", async (e) => {
    e.preventDefault(); if (busy) return;
    const f = new FormData(e.target), btn = form.querySelector("[type=submit]"), msg = form.querySelector(".brand-msg"), was = editing;
    busy = btn.disabled = true; msg.textContent = "";
    try {
      const { person } = await api(was ? "/people/save" : "/people", { email: f.get("email"), name: f.get("name"), role: f.get("role"), kind: f.get("kind"), brand_id: f.get("brand_id"), access: f.getAll("access"), active: was ? was.active : true });
      took(person); form.innerHTML = ""; editing = null;
      if (!was) el.said.textContent = `${person.name} ברשימה. כדי שאפשר יהיה להיכנס, שולחים את ההסבר מהכפתור "העתקת הסבר כניסה".`;
      await closeCreate();
    } catch (err) { msg.textContent = err.message; }
    busy = btn.disabled = false;
  });

  return {
    refresh: load,
    show() { if (!data && (data = get("people") || null)) render(); load(); },
    leave() { editing = null; el.said.textContent = ""; },
    async opened() {
      if (!data) { form.innerHTML = skeleton.blocks(3, "sk-item"); await load(); }
      if (!data) { form.innerHTML = `<p class="is-bad">${esc(el.error.textContent)}</p>`; return; }
      const half = form.querySelector("form");
      if (editing || !half || half.querySelector("[name=email]").readOnly) drawForm(editing);   // a half-written new person stays
      if (matchMedia("(hover: hover)").matches) form.querySelector(editing ? "[name=name]" : "[name=email]").focus({ preventScroll: true });
    },
    forget() { editing = null; },
  };
};
