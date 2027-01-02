/* =============================================================================
   PEAR · Admin - the "Tasks" room, and the home page (/api/admin/tasks, /home; lib/tasks.js)
   One store of tasks feeds both: a change made in either shows in the other.
   A status changes from the row itself, except "done": that opens the sheet, which asks what was
   done. The sheet also holds the notes the admins write to each other. The task's fields save
   themselves. Two admin addresses with the same name are one person here.
   ============================================================================= */
window.PearTasks = (root, { api, esc, skeleton, get, put, form, sheet, compose, closeCreate }) => {
  const STATUS = { todo: "לא התחילה", doing: "בעבודה", waiting: "מחכה למישהו", stuck: "נתקעה", done: "גמורה", cancelled: "בוטלה" };
  const ORDER = ["stuck", "doing", "waiting", "todo", "done", "cancelled"];
  const TOPICS = ["מוצר", "לידים", "כספים", "קוד", "ממשק", "אאוטריץ׳", "מדיה", "פגישות", "מותגים וחנויות", "פיתוח", "כללי"];
  const NEW_TOPIC = "+", ME = "@me", NOBODY = "@none", STEP = 80;
  const DUE = { late: "באיחור", today: "להיום", week: "ב-7 הימים הקרובים", none: "בלי תאריך" };
  const isOpen = (t) => t.status !== "done" && t.status !== "cancelled";
  const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jerusalem" });
  const daysTo = (d) => Math.round((Date.parse(d) - Date.parse(today())) / 86_400_000);
  const day = (d, o = { day: "numeric", month: "short" }) => new Intl.DateTimeFormat("he-IL", { timeZone: "UTC", ...o }).format(Date.parse(d));

  let data = null, shown = STEP;
  const listeners = [];
  const filter = { status: "open", who: "", topic: "", due: "", text: "", ...(get("task-filter") || {}), text: "" };

  /* ── people ── */
  const CHANNELS = { product: "מוצר", leads: "לידים", finance: "כספים", code: "קוד" };
  const nameOf = (email) => email?.startsWith("channel:") ? `ערוץ ה${CHANNELS[email.slice(8)] || email.slice(8)}` : data?.people.find((p) => p.email === email)?.name || (email || "").split("@")[0];
  const names = () => [...new Set((data?.people || []).map((p) => p.name))];
  const owners = (t) => [...new Set((t.assignees || []).map(nameOf))];
  const isMine = (t) => owners(t).includes(nameOf(data.me));
  /* A note someone else wrote since I last opened the task here. */
  const unread = (t) => !!t.notes?.last_by && nameOf(t.notes.last_by) !== nameOf(data.me) && t.notes.last_at > (get("task-seen")?.[t.id] || "");
  const emailFor = (name) => nameOf(data.me) === name ? data.me : data.people.find((p) => p.name === name).email;

  /* ── one row ── */
  function dueLabel(t) {
    if (!t.due_on) return "";
    if (!isOpen(t)) return day(t.due_on);
    const n = daysTo(t.due_on);
    if (n < 0) return n === -1 ? "באיחור של יום" : n === -2 ? "באיחור של יומיים" : `באיחור של ${-n} ימים`;
    return n === 0 ? "היום" : n === 1 ? "מחר" : n < 7 ? day(t.due_on, { weekday: "long" }) : day(t.due_on);
  }
  const options = (list, value) => list.map(([v, l]) => `<option value="${esc(v)}"${v === value ? " selected" : ""}>${esc(l)}</option>`).join("");
  const statusSelect = (t, attr) => `<select class="status status--${t.status}" ${attr} aria-label="מצב המשימה">${options(Object.entries(STATUS), t.status)}</select>`;
  function rowHTML(t, who = true) {
    const late = isOpen(t) && t.due_on && daysTo(t.due_on) < 0;
    return `<div class="task${isOpen(t) ? "" : " is-closed"}" data-id="${esc(t.id)}">
      <button type="button" class="task__main" data-task="open">
        <b>${t.urgent && isOpen(t) ? `<i class="task__flag">דחוף</i>` : ""}<bdi>${esc(t.title)}</bdi></b>
        <span><i class="task__topic">${esc(t.topic)}</i>${who ? `<i>${esc(owners(t).join(" ו")) || "לא שויכה"}</i>` : ""}${t.due_on ? `<i class="${late ? "is-bad" : ""}">${dueLabel(t)}</i>` : ""}${t.updated_at ? `<i>עודכן ${new Date(t.updated_at).toLocaleDateString("he-IL", { day: "numeric", month: "short", timeZone: "Asia/Jerusalem" })}</i>` : ""}${unread(t) ? `<i class="task__new">הערה חדשה</i>` : t.notes?.n ? `<i>${t.notes.n === 1 ? "הערה אחת" : `${t.notes.n} הערות`}</i>` : ""}</span>
      </button>${statusSelect(t, `data-task="status"`)}</div>`;
  }
  const byNeed = (a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status)
    || (isOpen(a) ? b.urgent - a.urgent || (a.due_on || "9").localeCompare(b.due_on || "9") : 0)
    || (b.done_at || b.created_at).localeCompare(a.done_at || a.created_at);

  /* ── the room ── */
  root.innerHTML = `
    <section class="card">
      <div class="chips" data-el="chips" role="group" aria-label="סינון לפי מצב">${skeleton.blocks(1)}</div>
      <div class="task-tools">
        <select data-filter="who" aria-label="סינון לפי אחראי"></select>
        <select data-filter="topic" aria-label="סינון לפי נושא"></select>
        <select data-filter="due" aria-label="סינון לפי מועד"></select>
        <input type="search" data-filter="text" placeholder="חיפוש משימה" aria-label="חיפוש משימה">
      </div>
      <p class="is-bad" role="alert" data-el="error" hidden></p>
      <div class="task-list" data-el="list">${skeleton.blocks(5, "sk-item")}</div>
      <button class="dash-btn full-page-trigger" type="button" data-el="more" hidden>עוד משימות</button>
    </section>`;
  const el = Object.fromEntries([...root.querySelectorAll("[data-el]")].map((e) => [e.dataset.el, e]));
  const fields = Object.fromEntries([...root.querySelectorAll("[data-filter]")].map((e) => [e.dataset.filter, e]));
  const seen = {};
  const draw = (name, html, node = el[name]) => { if (seen[name] !== html) { seen[name] = html; node.innerHTML = html; } };
  const fail = (text) => { el.error.textContent = text || ""; el.error.hidden = !text; };

  const topics = () => [...new Set([...TOPICS, ...(data?.tasks || []).map((t) => t.topic)])];
  const matches = {
    who: (t, v) => v === ME ? isMine(t) : v === NOBODY ? !t.assignees?.length : owners(t).includes(v),
    topic: (t, v) => t.topic === v,
    due: (t, v) => v === "none" ? !t.due_on : !!t.due_on && (v === "late" ? isOpen(t) && daysTo(t.due_on) < 0 : v === "today" ? daysTo(t.due_on) === 0 : daysTo(t.due_on) >= 0 && daysTo(t.due_on) <= 7),
    text: (t, v) => `${t.title} ${t.details || ""}`.toLowerCase().includes(v.toLowerCase()),
    status: (t, v) => v === "all" || (v === "open" ? isOpen(t) : t.status === v),
  };
  const passes = (t, keys) => keys.every((k) => !filter[k] || matches[k](t, filter[k]));

  function render() {
    if (!data) return;
    /* A remembered filter for a person or topic that is gone would hide everything with no way to see why. */
    if (filter.who && ![ME, NOBODY, ...names()].includes(filter.who)) filter.who = "";
    if (filter.topic && !topics().includes(filter.topic)) filter.topic = "";
    draw("who", options([["", "כל האחראים"], [ME, "המשימות שלי"], ...names().filter((n) => n !== nameOf(data.me)).map((n) => [n, n]), [NOBODY, "לא שויכו"]]), fields.who);
    draw("topic", options([["", "כל הנושאים"], ...topics().map((x) => [x, x])]), fields.topic);
    draw("due", options([["", "כל המועדים"], ...Object.entries(DUE)]), fields.due);
    for (const [k, f] of Object.entries(fields)) if (f.value !== filter[k]) f.value = filter[k];

    const rest = data.tasks.filter((t) => passes(t, ["who", "topic", "due", "text"]));
    const n = (s) => rest.filter((t) => matches.status(t, s)).length;
    draw("chips", [["open", "פתוחות"], ...Object.entries(STATUS), ["all", "הכול"]].map(([k, l]) =>
      `<button type="button" class="chip" data-status="${k}" aria-pressed="${filter.status === k}">${l}<b>${n(k)}</b></button>`).join(""));

    const list = rest.filter((t) => matches.status(t, filter.status)).sort(byNeed), page = list.slice(0, shown);
    const groups = ORDER.map((s) => [s, page.filter((t) => t.status === s)]).filter(([, g]) => g.length);
    const filtered = filter.who || filter.topic || filter.due || filter.text;
    draw("list", list.length ? groups.map(([s, g]) => `<section>${groups.length > 1 ? `<h2 class="task-group">${STATUS[s]}</h2>` : ""}${g.map((t) => rowHTML(t)).join("")}</section>`).join("")
      : `<div class="empty">${!data.tasks.length ? "אין עדיין משימות. מוסיפים אחת בכפתור +." : filtered ? `אין משימות שמתאימות לסינון.<br><button type="button" class="dash-btn" data-clear>ניקוי הסינון</button>` : filter.status === "open" ? "אין משימות פתוחות." : "אין משימות במצב הזה."}</div>`);
    el.more.hidden = list.length <= shown;
  }
  function setFilter(patch) {
    Object.assign(filter, patch); shown = STEP;
    put("task-filter", { ...filter, text: "" }); render();
  }
  root.addEventListener("click", (e) => {
    const chip = e.target.closest("[data-status]");
    if (chip) return setFilter({ status: chip.dataset.status });
    if (e.target.closest("[data-clear]")) return setFilter({ who: "", topic: "", due: "", text: "" });
    if (e.target.closest('[data-el="more"]')) { shown += STEP; render(); }
  });
  for (const [k, f] of Object.entries(fields)) f.addEventListener(k === "text" ? "input" : "change", () => setFilter({ [k]: f.value.trim() }));

  /* ── the store ── */
  function changed() { put("tasks", data); render(); listeners.forEach((run) => run()); }
  function adopt(d) { data = { me: d.me, people: d.people, tasks: d.tasks }; fail(""); changed(); }
  function took(task, gone) {
    const at = data.tasks.findIndex((t) => t.id === task.id);
    if (gone) data.tasks = data.tasks.filter((t) => t.id !== task.id);
    else data.tasks = at < 0 ? [task, ...data.tasks] : data.tasks.map((t) => t.id === task.id ? { ...t, ...task } : t);
    changed();
  }
  async function load() {
    try { adopt(await api("/tasks?_=" + Date.now())); }
    catch (err) { fail(err.message); if (!data) { el.chips.innerHTML = ""; el.list.innerHTML = ""; delete seen.chips; delete seen.list; } }
  }

  /* Rows act the same in the room and on the home page. */
  function bindRows(node, onError) {
    node.addEventListener("click", (e) => { if (e.target.closest('[data-task="open"]')) openTask(e.target.closest(".task").dataset.id); });
    node.addEventListener("change", async (e) => {
      if (e.target.dataset.task !== "status") return;
      const row = e.target.closest(".task"), id = row.dataset.id, status = e.target.value;
      if (status === "done") { e.target.value = data.tasks.find((t) => t.id === id).status; return openTask(id, true); }
      e.target.className = `status status--${status}`; e.target.disabled = true; onError("");
      try {
        const [{ task }] = await Promise.all([api("/tasks/" + id, { status }), new Promise((r) => setTimeout(r, 260))]);
        row.classList.add("is-moving"); await new Promise((r) => setTimeout(r, 180));
        took(task);
        /* The row may have come back identical in place, so its own marks are undone here. */
        row.classList.remove("is-moving"); e.target.disabled = false;
      } catch (err) {
        const was = data.tasks.find((t) => t.id === id)?.status || "todo";
        e.target.value = was; e.target.className = `status status--${was}`; e.target.disabled = false; onError(err.message);
      }
    });
  }
  bindRows(el.list, fail);

  /* ── the fields, in the "+" panel and in the sheet ── */
  const grow = (t) => { t.style.height = "auto"; if (t.scrollHeight) t.style.height = t.scrollHeight + 2 + "px"; };
  function fieldsHTML(t) {
    const who = owners(t), all = [...new Set([...names(), ...who])];
    return `
      <label class="note note--title"><span>המשימה</span><textarea name="title" rows="1" maxlength="200" placeholder="מה צריך לעשות?">${esc(t.title)}</textarea></label>
      <div class="note-grid">
        <fieldset class="note note--who"><legend>מי אחראי (אפשר יותר מאחד)</legend><div>${all.map((n) => `<label class="pick"><input type="checkbox" name="who" value="${esc(n)}"${who.includes(n) ? " checked" : ""}><span>${esc(n)}</span></label>`).join("")}</div></fieldset>
        <label class="note"><span>נושא</span><select name="topic" data-was="${esc(t.topic)}">${options([...new Set([...topics(), t.topic])].map((x) => [x, x]).concat([[NEW_TOPIC, "נושא חדש…"]]), t.topic)}</select></label>
        <label class="note"><span>מצב</span><select name="status">${options(Object.entries(STATUS).filter(([s]) => t.id || s !== "done"), t.status)}</select></label>
        <label class="note"><span>עד מתי (לא חובה)</span><input name="due_on" type="date" value="${esc(t.due_on || "")}"></label>
      </div>
      <label class="switch"><input type="checkbox" name="urgent"${t.urgent ? " checked" : ""}><span>דחוף</span></label>
      <label class="note"><span>פירוט</span><textarea name="details" rows="2" maxlength="5000" placeholder="פרטים, קישורים, ומה תוקע אם נתקעה">${esc(t.details || "")}</textarea></label>`;
  }
  /* A person already on the task keeps the address they were added with. */
  const valueOf = (f) => f.name === "who" ? { assignees: [...f.closest("fieldset").querySelectorAll(":checked")].map((c) => shownTask?.assignees.find((a) => nameOf(a) === c.value) || emailFor(c.value)) }
    : { [f.name]: f.type === "checkbox" ? f.checked : f.value };
  /* false when the person changed their mind about a new topic */
  function topicPicked(select) {
    if (select.value === NEW_TOPIC) {
      const name = (prompt("שם הנושא החדש:") || "").replace(/\s+/g, " ").trim().slice(0, 40);
      if (!name || name === NEW_TOPIC) { select.value = select.dataset.was; return false; }
      if (![...select.options].some((o) => o.value === name)) select.add(new Option(name, name), select.options.length - 1);
      select.value = name;
    }
    select.dataset.was = select.value; return true;
  }

  /* ── a new task ── */
  let blank = "";
  const formSig = () => JSON.stringify([...form.querySelectorAll("[name]")].map((f) => f.type === "checkbox" ? f.checked : f.value));
  function newForm() {
    const who = [ME, ""].includes(filter.who) ? data.me : filter.who === NOBODY ? null : emailFor(filter.who);
    form.innerHTML = `<h2 class="card__title">משימה חדשה</h2><form class="task-form" novalidate>${fieldsHTML({ title: "", topic: filter.topic || "כללי", status: "todo", assignees: who ? [who] : [] })}
      <button class="dash-btn is-primary" type="submit">הוספת המשימה</button><p class="brand-msg" role="status"></p></form>`;
    blank = formSig();
  }
  form.addEventListener("input", (e) => { if (e.target.tagName === "TEXTAREA") grow(e.target); });
  form.addEventListener("change", (e) => { if (e.target.name === "topic") topicPicked(e.target); });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = form.querySelector("[type=submit]"), msg = form.querySelector(".brand-msg");
    btn.disabled = true; msg.textContent = "";
    try {
      const { task } = await api("/tasks", Object.assign({}, ...[...form.querySelectorAll("[name]")].map(valueOf)));
      form.innerHTML = "";
      /* The new task must be seen, so a filter that would hide it is let go. */
      if (!passes(task, ["who", "topic", "due", "text", "status"])) Object.assign(filter, { who: "", topic: "", due: "", text: "", status: isOpen(task) ? "open" : task.status });
      put("task-filter", { ...filter, text: "" });
      took(task); await closeCreate();
      el.list.querySelector(`[data-id="${task.id}"]`)?.classList.add("is-new");
    } catch (err) { msg.textContent = err.message; }
    btn.disabled = false;
  });

  /* ── one task ── */
  let shownTask = null, pending = {}, timer = 0, saving = Promise.resolve();
  const status = (text, bad) => { const s = sheet.body.querySelector("[data-saved]"); if (s) { s.textContent = text; s.classList.toggle("is-bad", !!bad); } };

  /* Words with an optional screenshot: a note to each other, and what was done when a task is finished. */
  const MARK = `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3"/><circle cx="9" cy="10.5" r="1.6"/><path d="M4 17l5-4 3.5 2.5L16 12l4.5 4"/></svg>`;
  const composer = (kind, label, place, go) => `<div class="compose" data-compose="${kind}">
      <label class="note"><span>${label}</span><textarea data-words rows="2" maxlength="3000" placeholder="${place}"></textarea></label>
      <div class="compose__shot" data-shot hidden></div><p class="is-bad" role="alert" data-bad hidden></p>
      <div class="compose__do"><button type="button" class="dash-btn is-primary" data-do="${kind}">${go}</button>
        <label class="dash-btn compose__file"><input type="file" accept="image/*" aria-label="צירוף צילום מסך">${MARK}<span>צילום מסך</span></label>
        ${kind === "finish" ? `<button type="button" class="dash-btn" data-do="unfinish">ביטול</button>` : ""}</div></div>`;
  let shots = {};
  const box = (kind) => sheet.body.querySelector(`[data-compose="${kind}"]`);
  const words = (kind) => box(kind)?.querySelector("[data-words]").value.trim() || "";
  function bad(kind, text) { const p = box(kind).querySelector("[data-bad]"); p.textContent = text; p.hidden = !text; }
  function setShot(kind, src) {
    if (src) shots[kind] = src; else delete shots[kind];
    const s = box(kind).querySelector("[data-shot]"); s.hidden = !src;
    s.innerHTML = src ? `<img src="${src}" alt="צילום המסך שצורף"><button type="button" class="dash-btn" data-do="unshot">הסרה</button>` : "";
  }
  /* A phone's screenshot is several megabytes; 1600 pixels keep its text readable at a tenth of that. */
  async function shrink(file) {
    let img; try { img = await createImageBitmap(file, { imageOrientation: "from-image" }); } catch { throw new Error("אי אפשר לקרוא את התמונה הזאת. אפשר לנסות צילום מסך אחר."); }
    const k = Math.min(1, 1600 / Math.max(img.width, img.height)), c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k));
    const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height); img.close();
    return c.toDataURL("image/jpeg", .82);
  }
  async function attach(kind, file) {
    if (!file) return;
    bad(kind, "");
    try { const src = await shrink(file); if (box(kind)) setShot(kind, src); } catch (err) { if (box(kind)) bad(kind, err.message); }
  }

  let written = null;
  const when = (at) => new Date(at).toLocaleString("he-IL", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Jerusalem" });
  function noteHTML(n) {
    const who = `<b><bdi>${esc(nameOf(n.author))}</bdi></b><time>${when(n.created_at)}</time>`;
    if (n.kind === "event") return `<li class="said said--event"><p>${esc(n.body)}</p><div>${who}</div></li>`;
    return `<li class="said${n.kind === "proof" ? " said--proof" : ""}" data-note="${esc(n.id)}"><div>${who}${n.kind === "proof" ? `<i>מה בוצע</i>` : n.author === data.me ? `<button type="button" data-do="unsay">מחיקה</button>` : ""}</div>
      ${n.body ? `<p dir="auto">${esc(n.body)}</p>` : ""}${n.has_image ? `<button type="button" class="said__shot" data-do="zoom" aria-label="הגדלת צילום המסך"><i class="sk"></i></button>` : ""}</li>`;
  }
  const pictures = new Map();                          // note id -> data URL, for as long as the page is open
  function drawNotes() {
    const list = sheet.body.querySelector("[data-notes]"); if (!list || !written) return;
    list.innerHTML = written.length ? written.map(noteHTML).join("") : `<li class="said said--event"><p>אין עדיין הערות.</p></li>`;
    for (const n of written) if (n.has_image) picture(n.id);
  }
  async function picture(id) {
    const place = () => sheet.body.querySelector(`[data-note="${id}"] .said__shot`);
    try {
      if (!pictures.has(id)) pictures.set(id, (await api(`/tasks/notes/${id}/image`)).image);
      if (place()) place().innerHTML = `<img src="${pictures.get(id)}" alt="צילום מסך">`;
    } catch (err) { if (place()) place().outerHTML = `<p class="is-bad">${esc(err.message)}</p>`; }
  }
  async function loadNotes(id) {
    try {
      const { notes } = await api(`/tasks/${id}/notes?_=${Date.now()}`);
      if (shownTask?.id !== id) return;
      written = notes; drawNotes();
      const said = notes.filter((n) => n.kind !== "event"), last = said.at(-1);
      if (last) put("task-seen", { ...get("task-seen"), [id]: last.created_at });
      took({ id, notes: last ? { n: said.length, last_by: last.author, last_at: last.created_at } : { n: 0 } });
    } catch (err) { const l = sheet.body.querySelector("[data-notes]"); if (l && shownTask?.id === id) l.innerHTML = `<li class="is-bad">${esc(err.message)}</li>`; }
  }

  function takeHTML(t) {
    const closed = !isOpen(t);
    if (!closed && isMine(t) && owners(t).length === 1) return "";
    return `<button class="dash-btn" type="button" data-do="take">${closed ? "לקחת אחריות ולפתוח מחדש" : "לקחת אחריות"}</button>`;
  }
  function askProof(on) {
    const f = sheet.body.querySelector("[data-finish]"); f.classList.toggle("is-open", on); f.inert = !on;
    if (!on) return;
    f.scrollIntoView({ block: "nearest", behavior: "smooth" }); box("finish").querySelector("[data-words]").focus({ preventScroll: true });
  }
  /* The fields again, after a change that did not come from them. */
  function redraw(t) {
    shownTask = t; sheet.body.querySelector("[data-fields]").innerHTML = fieldsHTML(t); sheet.body.querySelector("[data-take]").innerHTML = takeHTML(t);
    sheet.body.querySelectorAll("textarea").forEach(grow);
  }
  function openTask(id, finish) {
    const t = data.tasks.find((x) => x.id === id); if (!t) return;
    shownTask = t; pending = {}; saving = Promise.resolve(); shots = {}; written = null;
    const made = new Date(t.created_at).toLocaleDateString("he-IL", { day: "numeric", month: "long", timeZone: "Asia/Jerusalem" });
    sheet.body.innerHTML = `
      <header class="sheet__head"><div><h2>משימה</h2><p>${t.created_by ? `נוספה על ידי ${esc(nameOf(t.created_by))}, ` : "נוספה ב-"}${made}</p></div>
        <div class="sheet__acts"><button type="button" class="dash-btn sheet__bin" data-do="delete" aria-label="מחיקת המשימה"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l.9 12.5h9.2L17.5 7M10.3 11v5M13.7 11v5"/></svg><span>מחיקה</span></button>
        <button type="button" class="sheet__close" data-do="close" aria-label="סגירה"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div></header>
      <div class="sheet__scroll"><p class="meet__hint" role="status" data-saved>השינויים נשמרים לבד.</p>
        <div class="finish" data-finish inert><div>${composer("finish", "מה בוצע? (תיאור, צילום מסך או שניהם)", "מה עשית, ואיפה רואים את זה", "סיום המשימה")}</div></div>
        <div data-fields>${fieldsHTML(t)}</div><div class="take" data-take>${takeHTML(t)}</div>
        <div class="detail__part"><h3>הערות</h3><ul class="saids" data-notes>${skeleton.blocks(1, "sk-item")}</ul>
          ${composer("say", "הערה חדשה", "מי שמנהל את האדמין ומי שאחראי על המשימה רואים את זה", "שליחה")}</div></div>`;
    sheet.open("משימה: " + t.title);
    sheet.body.querySelectorAll("textarea").forEach(grow);
    if (finish) askProof(true);
    loadNotes(id);
  }
  function edited(patch, soon) { Object.assign(pending, patch); status("שומר…"); clearTimeout(timer); timer = setTimeout(() => flush().catch(() => {}), soon ? 0 : 800); }
  function flush() {
    clearTimeout(timer);
    const id = shownTask?.id, patch = pending; pending = {};
    if (!id || !Object.keys(patch).length) return saving;
    return (saving = saving.catch(() => {}).then(() => api("/tasks/" + id, patch)).then(
      ({ task }) => { if (shownTask?.id === id) { shownTask = { ...shownTask, ...task }; sheet.body.querySelector("[data-take]").innerHTML = takeHTML(shownTask); } took(task);
        if (patch.status) loadNotes(id); if (!Object.keys(pending).length) status("נשמר"); },
      (err) => { pending = { ...patch, ...pending }; status("לא נשמר: " + err.message, true); throw err; }));
  }
  sheet.body.addEventListener("input", (e) => {
    if (e.target.tagName !== "TEXTAREA") return;
    grow(e.target); if (e.target.name) edited(valueOf(e.target));
  });
  sheet.body.addEventListener("paste", (e) => {
    const kind = e.target.closest("[data-compose]")?.dataset.compose, file = [...(e.clipboardData?.files || [])].find((x) => x.type.startsWith("image/"));
    if (kind && file) { e.preventDefault(); attach(kind, file); }
  });
  sheet.body.addEventListener("change", (e) => {
    const f = e.target;
    if (f.type === "file") { attach(f.closest("[data-compose]").dataset.compose, f.files[0]); f.value = ""; return; }
    if (f.name === "status" && f.value === "done" && shownTask.status !== "done") { f.value = shownTask.status; return askProof(true); }
    if (!f.name || f.tagName === "TEXTAREA" || (f.name === "topic" && !topicPicked(f))) return;
    edited(valueOf(f), true);
  });
  sheet.body.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-do]"); if (!btn) return;
    const what = btn.dataset.do, kind = btn.closest("[data-compose]")?.dataset.compose, id = shownTask.id;
    if (what === "close") return sheet.close();
    if (what === "unshot") return setShot(kind);
    if (what === "unfinish") return askProof(false);
    if (what === "zoom") return zoom(pictures.get(btn.closest("[data-note]").dataset.note));
    if (what !== "delete") {
      if (what === "unsay" && !confirm("למחוק את ההערה?")) return;
      if (kind && !words(kind) && !shots[kind]) return bad(kind, kind === "finish" ? "כדי לסיים צריך לכתוב מה בוצע או לצרף צילום מסך." : "אין מה לשלוח.");
      btn.disabled = true; btn.classList.add("is-busy"); if (kind) bad(kind, "");
      try {
        if (what === "unsay") await api(`/tasks/notes/${btn.closest("[data-note]").dataset.note}/delete`, {});
        else if (what === "say") { await api(`/tasks/${id}/notes`, { body: words("say"), image: shots.say }); if (shownTask?.id === id) { box("say").querySelector("[data-words]").value = ""; setShot("say"); } }
        else {
          await flush();
          const { task } = what === "take" ? await api(`/tasks/${id}/take`, {}) : await api("/tasks/" + id, { status: "done", proof: { body: words("finish"), image: shots.finish } });
          took(task);
          if (shownTask?.id === id) { redraw({ ...shownTask, ...task }); if (what === "finish") { box("finish").querySelector("[data-words]").value = ""; setShot("finish"); } askProof(false); status(what === "take" ? "האחריות עברה אליך." : "המשימה הסתיימה."); }
        }
        await loadNotes(id);
      } catch (err) { if (shownTask?.id === id) { if (kind) bad(kind, err.message); else status(err.message, true); } }
      btn.disabled = false; btn.classList.remove("is-busy");
      return;
    }
    if (!confirm(`למחוק את המשימה "${shownTask.title}"?\n\nגם ההערות וצילומי המסך שלה יימחקו, ואי אפשר לשחזר.`)) return;
    btn.disabled = true;
    try {
      clearTimeout(timer); pending = {}; await saving.catch(() => {}); pending = {};
      const t = shownTask; await api(`/tasks/${t.id}/delete`, {});
      shots = {}; sheet.body.querySelectorAll("[data-words]").forEach((w) => { w.value = ""; });   // nothing left to ask about on the way out
      await sheet.close(); took(t, true);
    } catch (err) { status(err.message, true); btn.disabled = false; }
  });
  function zoom(src) {
    if (!src) return;
    const d = document.createElement("dialog"); d.className = "zoom"; d.setAttribute("aria-label", "צילום מסך");
    d.innerHTML = `<button type="button" aria-label="סגירה"><img src="${src}" alt="צילום מסך"></button>`;
    d.addEventListener("click", () => d.close()); d.addEventListener("keydown", (e) => e.stopPropagation());   // Escape closes the picture, not the sheet under it
    d.addEventListener("close", () => d.remove());
    document.body.append(d); d.showModal();
  }
  document.addEventListener("visibilitychange", () => { if (document.hidden) flush().catch(() => {}); });
  sheet.beforeClose = async () => {
    if ((words("say") || words("finish") || shots.say || shots.finish) && !confirm("מה שכתבת או צירפת עוד לא נשלח. לסגור בכל זאת?")) return false;
    try { await flush(); } catch { if (!confirm("השינויים האחרונים לא נשמרו. לסגור בכל זאת?")) return false; }
    clearTimeout(timer); pending = {}; shownTask = null; saving = Promise.resolve();
    return true;
  };

  return {
    refresh: load,
    show() { const kept = !data && get("tasks"); if (kept) adopt(kept); load(); },
    async opened() {
      if (!data) { form.innerHTML = skeleton.blocks(3, "sk-item"); await load(); }
      if (!data) { form.innerHTML = `<p class="is-bad">${esc(el.error.textContent)}</p>`; return; }
      if (!form.querySelector("form") || formSig() === blank) newForm();   // half-written words stay
      form.querySelectorAll("textarea").forEach(grow);
      if (matchMedia("(hover: hover)").matches) form.querySelector("[name=title]").focus({ preventScroll: true });
    },
    /* for the home page */
    adopt, bindRows, rowHTML, setFilter, ME, byNeed, isOpen, daysTo,
    mine: () => data ? data.tasks.filter(isMine) : [],
    onChange: (run) => listeners.push(run),
  };
};

/* ── The home page: whoever is signed in sees their own tasks ─────────────── */
window.PearHome = (root, { api, esc, skeleton, get, put, tasks, go }) => {
  const TOP = 6, PERIODS = { 7: "7 ימים", 30: "30 יום", all: "מההתחלה" };
  const tz = { timeZone: "Asia/Jerusalem" };
  const num = (n) => Number(n || 0).toLocaleString("en-US");
  root.innerHTML = `
    <header class="hello" data-el="hello">${skeleton.blocks(1, "sk-hello")}</header>
    <div class="home-grid">
      <section class="card home-tasks" data-part="tasks">
        <div class="agenda__head"><h2 class="card__title">המשימות שלי</h2><button class="dash-btn" type="button" data-go="tasks">כל המשימות</button></div>
        <p class="is-bad" role="alert" data-el="error" hidden></p>
        <div data-el="tasks">${skeleton.blocks(4, "sk-item")}</div>
      </section>
      <div class="home-side">
        <section class="card next" data-el="next" data-part="meeting">${skeleton.blocks(1, "sk-next")}</section>
        <section class="card" data-part="stats"><h2 class="card__title">העבודה שלנו</h2><div class="home-stats" data-el="stats">${skeleton.blocks(4, "sk-tile")}</div></section>
      </div>
    </div>
    <section class="card insights" data-part="insights">
      <div class="agenda__head"><h2 class="card__title">האנליטיקות</h2>
        <div class="chips" role="group" aria-label="תקופה">${Object.entries(PERIODS).map(([k, l]) => `<button type="button" class="chip" data-period="${k}">${l}</button>`).join("")}</div></div>
      <p class="is-bad" role="alert" data-el="insightsError" hidden></p>
      <div data-el="insights">${skeleton.blocks(1, "sk-insights")}</div>
    </section>`;
  const el = Object.fromEntries([...root.querySelectorAll("[data-el]")].map((e) => [e.dataset.el, e]));
  const seen = {};
  const draw = (name, html) => { if (seen[name] !== html) { seen[name] = html; el[name].innerHTML = html; } };
  const fail = (text) => { el.error.textContent = text || ""; el.error.hidden = !text; };
  let data = null;

  const count = (n, one, many) => n === 1 ? one : `${n} ${many}`;
  function hello() {
    const hour = +new Intl.DateTimeFormat("en-GB", { ...tz, hour: "2-digit", hourCycle: "h23" }).format(new Date());
    const part = hour < 5 ? "לילה טוב" : hour < 12 ? "בוקר טוב" : hour < 17 ? "צהריים טובים" : hour < 21 ? "ערב טוב" : "לילה טוב";
    const mine = tasks.mine().filter(tasks.isOpen), due = mine.filter((t) => t.due_on && tasks.daysTo(t.due_on) <= 0).length;
    const line = !data.tasks || data.tasks.error ? "" : !mine.length ? "אין לך משימות פתוחות." : `${count(mine.length, "משימה פתוחה אחת", "משימות פתוחות")}${due ? `, ${count(due, "אחת מהן להיום או באיחור", "מהן להיום או באיחור")}` : ""}.`;
    return `<p>${new Date().toLocaleDateString("he-IL", { ...tz, weekday: "long", day: "numeric", month: "long" })}</p>
      <h2>${data.birthday ? "יום הולדת שמח" : part}, <bdi>${esc(data.name)}</bdi><button type="button" data-rename aria-label="שינוי השם שלי"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20l1-4.5L16.5 4a2.1 2.1 0 0 1 3 3L8 18.5 4 20z"/></svg></button></h2>
      <p>${line}</p>`;
  }
  function next() {
    const { value: m, error } = data.meeting;
    if (error) return `<h2>הפגישה הקרובה</h2><p>${esc(error)}</p>`;
    if (!m) return `<h2>הפגישה הקרובה</h2><p>אין פגישות קרובות.</p><button class="dash-btn" type="button" data-go="meetings">ליומן</button>`;
    const min = Math.round((Date.parse(m.starts_at) - Date.now()) / 60_000), n = tasks.daysTo(m.date);
    const when = min <= 0 ? "עכשיו" : min < 60 ? `בעוד ${count(min, "דקה", "דקות")}` : n === 0 ? "היום" : n === 1 ? "מחר" : n === 2 ? "בעוד יומיים" : `בעוד ${n} ימים`;
    return `<div class="next__top"><h2>הפגישה הקרובה</h2><span>${when}</span></div>
      <b class="next__brand"><bdi>${esc(m.brand_name)}</bdi></b>
      <p>${new Date(m.starts_at).toLocaleDateString("he-IL", { ...tz, weekday: "long", day: "numeric", month: "long" })} בשעה ${esc(m.time)}, ${m.duration_min} דקות</p>
      <p>${esc(m.contact_name)}${m.meeting_type ? ` · ${esc(m.meeting_type)}` : ""}${m.status === "sent" ? "" : " · ההזמנה עוד לא נשלחה"}</p>
      ${m.purpose ? `<p class="next__why">${esc(m.purpose)}</p>` : ""}
      <div class="next__do">${m.meet_link && m.status === "sent" ? `<a class="dash-btn is-primary" href="${esc(m.meet_link)}" target="_blank" rel="noopener">כניסה ל-Meet</a>` : ""}
        <button class="dash-btn" type="button" data-meeting="${esc(m.id)}">פרטים והכנה</button></div>`;
  }
  const tile = (n, label, note, to) => `<button type="button" class="home-stat" data-go="${to}"><b>${n}</b><span>${label}</span><small>${note}</small></button>`;
  function stats() {
    const mine = tasks.mine(), week = Date.now() - 7 * 86_400_000, s = data.stats?.value;
    const done = mine.filter((t) => t.status === "done" && Date.parse(t.done_at) > week).length, stuck = mine.filter((t) => t.status === "stuck").length;
    return [
      ...(!data.tasks || data.tasks.error ? [] : [tile(done, "משימות שגמרתי", "ב-7 ימים", "done"), tile(stuck, "משימות שנתקעו", "מהמשימות שלי", "stuck")]),
      ...(s ? [tile(num(s.accepted), "אישרו באאוטריץ׳", "מתחילת הפעילות", "outreach"), tile(num(s.replies), "ענו באאוטריץ׳", "מתחילת הפעילות", "outreach")] : []),
    ].join("") || `<p class="empty">${esc(data.stats?.error || "")}</p>`;
  }

  /* ── the analytics ── */
  let ins = null, period = PERIODS[get("home-period")] ? get("home-period") : "30";
  const pct = (n, of) => of ? Math.round((n / of) * 100) : 0;
  const slot = (at, o) => new Intl.DateTimeFormat("he-IL", { timeZone: "UTC", ...o }).format(Date.parse(at.length === 7 ? at + "-01" : at));
  function bars(rows, empty) {
    const max = Math.max(1, ...rows.map((r) => r.n));
    return rows.length ? `<ol class="rank">${rows.map((r) => `<li><span><bdi>${esc(r.name)}</bdi><b>${num(r.n)}</b></span><i style="--v:${r.n / max}"></i></li>`).join("")}</ol>` : `<p class="empty">${empty}</p>`;
  }
  function insightsHTML(p) {
    if (!p.sessions && !p.keys?.some((k) => k.n)) return `<p class="empty">אין מדידות בתקופה הזאת.</p>`;
    const diff = p.before ? Math.round((p.sessions / p.before - 1) * 100) : null, max = Math.max(1, ...p.series.map((d) => d.n));
    const months = period === "all", label = (d) => slot(d.at, months ? { month: "short", year: "2-digit" } : { day: "numeric", month: "numeric" });
    const g = p.gender, known = g.male + g.female, ends = [p.series[0], p.series.at(-1)];
    const keys = p.keys?.slice(0, 4), late = ins.keysSince && (months || p.series[0].at < ins.keysSince);
    return `
      <div class="ins-lead">
        <div><b>${num(p.sessions)}</b><span>מדידות</span>
          <p>${diff == null ? "" : `${diff >= 0 ? "עלייה" : "ירידה"} של ${Math.abs(diff)}% מהתקופה הקודמת. `}היום: ${num(ins.today)}</p></div>
        <figure><div class="ins-bars" dir="ltr" role="img" aria-label="${months ? "מדידות בכל חודש" : "מדידות בכל יום"}: ${p.series.map((d) => `${label(d)} ${d.n}`).join(", ")}">
          ${p.series.map((d) => `<i title="${label(d)}: ${num(d.n)}" style="--v:${d.n / max}"></i>`).join("")}</div>
          <figcaption dir="ltr"><span>${label(ends[0])}</span>${ends[0] === ends[1] ? "" : `<span>${label(ends[1])}</span>`}</figcaption></figure>
      </div>
      <div class="home-stats ins-tiles">
        ${tile(num(p.people), "משתמשים שונים", p.fresh == null ? (p.anonymous ? `ועוד ${num(p.anonymous)} מדידות בלי זיהוי` : "שמדדו לפחות פעם אחת") : `${num(p.fresh)} מהם חדשים`, "analytics")}
        ${tile(pct(p.again, p.people) + "%", "מדדו יותר מפעם אחת", `${num(p.again)} מתוך ${num(p.people)}`, "analytics")}
        ${p.carts == null ? "" : tile(num(p.carts), "הוספות לסל", "מתוך חדר המדידה", "overview")}
        ${p.sizes[0] ? tile(`<bdi>${esc(p.sizes[0].name)}</bdi>`, "המידה הנפוצה", `ב-${pct(p.sizes[0].n, p.sessions)}% מהמדידות`, "analytics") : ""}
      </div>
      <div class="ins-parts">
        <div><h3>גברים ונשים</h3>${known ? `
          <div class="ins-split" aria-hidden="true">${g.female ? `<i style="flex-grow:${g.female}"></i>` : ""}${g.male ? `<i class="is-male" style="flex-grow:${g.male}"></i>` : ""}</div>
          <p class="ins-key"><span><i></i>נשים <b>${pct(g.female, known)}%</b> (${num(g.female)})</span><span><i class="is-male"></i>גברים <b>${100 - pct(g.female, known)}%</b> (${num(g.male)})</span></p>` : `<p class="empty">אף אחד לא ציין מין.</p>`}
          ${g.unknown ? `<small>${num(g.unknown)} משתמשים לא ציינו, והם לא נכללים באחוזים.</small>` : ""}</div>
        <div><h3>המפתחות הכי בשימוש</h3>${keys ? bars(keys, "אין עדיין מפתחות.") : `<p class="empty">לא נטען.</p>`}
          ${keys?.length && late ? `<small>הספירה לפי מפתח התחילה ב-${slot(ins.keysSince, { day: "numeric", month: "numeric", year: "numeric" })}.</small>` : ""}</div>
        <div><h3>הבגדים הכי נמדדים</h3>${bars(p.garments, "אין שמות בגדים בתקופה הזאת.")}</div>
      </div>`;
  }
  function renderInsights() {
    root.querySelectorAll("[data-period]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.period === period));
    if (ins) draw("insights", insightsHTML(ins.periods[period]));
  }
  async function loadInsights() {
    let bad = "";
    try { ins = await api("/home/insights?_=" + Date.now()); put("home-insights", ins); }
    catch (err) { bad = err.message; if (!ins) draw("insights", ""); }
    el.insightsError.textContent = bad; el.insightsError.hidden = !bad;
    renderInsights();
  }
  function render() {
    if (!data) return;
    /* A room the person was not given has no part here. */
    const has = { tasks: data.tasks, meeting: data.meeting, stats: data.tasks || data.stats, insights: data.insights !== false };
    root.querySelectorAll("[data-part]").forEach((n) => { n.hidden = !has[n.dataset.part]; });
    draw("hello", hello()); if (data.meeting) draw("next", next()); draw("stats", stats());
    if (!data.tasks) return;
    const open = tasks.mine().filter(tasks.isOpen).sort(tasks.byNeed);
    draw("tasks", data.tasks.error ? `<p class="empty">${esc(data.tasks.error)}</p>` : open.length
      ? open.slice(0, TOP).map((t) => tasks.rowHTML(t, false)).join("") + (open.length > TOP ? `<button class="dash-btn full-page-trigger" type="button" data-go="mine">עוד ${open.length - TOP}</button>` : "")
      : `<p class="empty">אין משימות פתוחות על שמך.</p>`);
  }
  function take(d) {
    data = d;
    if (d.tasks?.value) tasks.adopt({ me: d.me, ...d.tasks.value });   // renders this page too
    render();
  }
  async function load() {
    try { const d = await api("/home?_=" + Date.now()); fail(""); take(d); put("home", d); }
    catch (err) { fail(err.message); if (!data) for (const k of ["hello", "tasks", "next", "stats"]) { delete seen[k]; draw(k, k === "next" ? `<h2>הפגישה הקרובה</h2><p>לא נטען.</p>` : ""); } }
  }
  const reload = async () => { const first = !data; if (first) await load(); await Promise.all([!first && load(), data?.insights !== false && loadInsights()]); };
  tasks.onChange(render);
  tasks.bindRows(el.tasks, fail);
  renderInsights();

  root.addEventListener("click", async (e) => {
    const pick = e.target.closest("[data-period]")?.dataset.period;
    if (pick) { period = pick; put("home-period", pick); return renderInsights(); }
    const to = e.target.closest("[data-go]")?.dataset.go, meeting = e.target.closest("[data-meeting]")?.dataset.meeting;
    if (meeting) return go("meetings", meeting);
    if (to === "mine" || to === "done" || to === "stuck") { tasks.setFilter({ who: tasks.ME, topic: "", due: "", text: "", status: to === "mine" ? "open" : to }); return go("tasks"); }
    if (to) return go(to);
    if (!e.target.closest("[data-rename]")) return;
    const name = (prompt("איך לקרוא לך?", data.name) || "").trim();
    if (!name || name === data.name) return;
    try { await api("/home/name", { name }); await load(); } catch (err) { fail(err.message); }
  });

  return { refresh: reload, show() {
    const kept = !data && get("home"); if (kept) take(kept); else render();
    if (!ins && (ins = get("home-insights") || null)) renderInsights();
    reload();
  } };
};
