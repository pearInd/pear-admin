/* PEAR widget · runs inside the free Scriptable app on an iPhone or iPad (lib/widget.js has the server's side).
   Called with BASE (the admin's address), CODE (the one-time code) and FILE (where this code is kept on the phone).
   small · medium · large · extra large, and the three lock-screen sizes. The widget's Parameter: משימות, פגישות or מדידות. */
const KEY = "pear-widget-token:" + BASE, FLIP = "pear-widget-flip", OPEN = "pear-widget-open", LOGO = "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";
const store = FileManager.local(), CACHE = store.joinPath(store.cacheDirectory(), "pear-widget.json");
const has = (k) => Keychain.contains(k), family = config.widgetFamily || null, locked = /^accessory/.test(family || "");
const flipped = has(FLIP);
const self = (query) => { const u = URLScheme.forRunningScript(); return u + (u.includes("?") ? "&" : "?") + query; };

/* An https link opens Safari, never the app on the home screen, so a tap runs this script and the script opens the app. */
const page = (room) => self("open=" + room);

const two = (light, dark) => Color.dynamic(new Color(light), new Color(dark));
const C = { ground: two("#F4F1EA", "#141416"), card: two("#FFFFFF", "#222226"), ink: two("#0D0D0D", "#F6F4EE"), soft: two("#6B6862", "#A5A29A"),
  pear: two("#9BB53A", "#A9C445"), pearInk: two("#56671A", "#C5DB73"), pearTint: two("#EAF0D3", "#333B1C"), red: two("#A3362B", "#FF9C8F"), redTint: two("#F8E3DF", "#472723"), line: two("#E5E1D6", "#34343A") };
const font = (size, weight = "regular") => Font[weight + "SystemFont"](size);
const STATUS = { todo: "להתחיל", doing: "בעבודה", waiting: "בהמתנה", stuck: "נתקעה" };

/* ── the server ── */
async function call(path, body, seconds = 15) {
  const r = new Request(BASE + "/api/widget" + path);
  r.timeoutInterval = seconds; r.headers = { "Content-Type": "application/json", ...(has(KEY) ? { Authorization: "Bearer " + Keychain.get(KEY) } : {}) };
  if (body) { r.method = "POST"; r.body = JSON.stringify(body); }
  let answer; try { answer = JSON.parse(await r.loadString()); } catch { throw new Error("אין חיבור לשרת. אפשר לנסות שוב."); }
  if (r.response.statusCode >= 400) { const e = new Error(answer.message || "הפעולה נכשלה."); e.lost = r.response.statusCode === 401; throw e; }
  return answer;
}
async function pair() {
  if (has(KEY) && has(KEY + ":code") && Keychain.get(KEY + ":code") === CODE) return;
  try { const { token } = await call("/pair", { code: CODE, device: Device.model() }); Keychain.set(KEY, token); Keychain.set(KEY + ":code", CODE); }
  catch (e) { if (!has(KEY)) throw e; Keychain.set(KEY + ":code", CODE); }   // an old copy of the script, on a phone that is connected already
}
function forget() { for (const k of [KEY, KEY + ":code"]) if (has(k)) Keychain.remove(k); if (store.fileExists(CACHE)) store.remove(CACHE); }
async function load() {
  try {
    await pair();
    const d = await call("");
    store.writeString(CACHE, JSON.stringify(d));
    await update(d.code);
    return d;
  } catch (e) {
    if (e.lost) { forget(); throw e; }
    if (store.fileExists(CACHE)) return { ...JSON.parse(store.readString(CACHE)), old: true };
    throw e;
  }
}
/* A newer version of this file is used from the next refresh on. */
async function update(version) {
  const mark = FILE + ".version";
  if (!version || (store.fileExists(mark) && store.readString(mark) === version)) return;
  try {
    const r = new Request(BASE + "/pear-widget-ios.js?v=" + version), text = await r.loadString();
    if (r.response.statusCode === 200 && text.startsWith("/* PEAR widget")) { store.writeString(FILE, text); store.writeString(mark, version); }
  } catch { /* the present version goes on working */ }
}

/* ── words ── */
const day = (d, today) => { const n = Math.round((Date.parse(d) - Date.parse(today)) / 864e5); return n === 0 ? "היום" : n === 1 ? "מחר" : n === -1 ? "אתמול" : d.split("-").reverse().slice(0, 2).map(Number).join("."); };
const when = (m, d) => (m.at <= Date.now() ? "עכשיו" : `${day(m.date, d.today)} ${m.time}`);
const tasksOf = (d) => d.tasks && !d.tasks.failed ? d.tasks : null, meetingsOf = (d) => Array.isArray(d.meetings) ? d.meetings.filter((m) => m.at + m.min * 6e4 > Date.now()) : null;
const count = (n, one, many) => n === 1 ? one : `${n} ${many}`;

const tall = !Device.screenSize || Device.screenSize().height >= 844;      // the widgets of a smaller phone are shorter

/* ── drawing. Cells are given from right to left; a phone that mirrors them can be turned around in the menu ── */
function row(parent, cells, { gap = 8, top = false } = {}) {
  const s = parent.addStack(); s.layoutHorizontally(); s.spacing = 0; top ? s.topAlignContent() : s.centerAlignContent();
  const order = flipped ? cells : [...cells].reverse();
  order.forEach((cell, i) => { if (i) s.addSpacer(gap); cell(s); });
  return s;
}
const fill = (s) => s.addSpacer();
function text(parent, value, size, weight, color, lines = 1) {
  const t = parent.addText(String(value)); t.font = font(size, weight); t.textColor = color; t.lineLimit = lines; t.rightAlignText(); if (lines === 1) t.minimumScaleFactor = 0.8;
  return t;
}
/* A line that starts at the right edge. */
const line = (parent, value, size, weight, color, lines) => row(parent, [(s) => text(s, value, size, weight, color, lines), fill], { gap: 0 });
const glyph = () => Image.fromData(Data.fromBase64String(LOGO));
function logo(parent, height, color) {
  const i = parent.addImage(glyph()); i.imageSize = new Size(height * 0.7, height); i.tintColor = color; i.resizable = true;
  return i;
}
function box(parent, color, radius, pad) { const s = parent.addStack(); s.layoutVertically(); s.backgroundColor = color; s.cornerRadius = radius; s.setPadding(...pad); return s; }
function pill(parent, value, color, ground, size = 11) { const s = parent.addStack(); s.centerAlignContent(); s.backgroundColor = ground; s.cornerRadius = 9; s.setPadding(4, 9, 4, 9); text(s, value, size, "semibold", color); return s; }

function header(w, d, title) {
  const cells = [(s) => logo(s, 22, C.ink), (s) => text(s, title, 15, "bold", C.ink), fill];
  if (d.old) cells.push((s) => text(s, "לא מעודכן", 10, "regular", C.soft));
  row(w, cells).url = page("home");
}
/* In the widget the pill changes the status by itself. Finishing needs words, so it opens a short question in Scriptable. */
function taskRow(parent, t, d) {
  const late = t.due && t.due < d.today, note = [t.urgent ? "דחוף" : "", t.due ? (late ? `באיחור, ${day(t.due, d.today)}` : day(t.due, d.today)) : ""].filter(Boolean).join(" · ");
  row(parent, [
    (s) => { const c = s.addStack(); c.size = new Size(26, 26); c.cornerRadius = 13; c.borderWidth = 1.5; c.borderColor = C.pear; c.centerAlignContent(); c.url = self("task=" + t.id); const i = c.addImage(SFSymbol.named("checkmark").image); i.imageSize = new Size(11, 11); i.tintColor = C.pearInk; },
    (s) => { const c = s.addStack(); c.layoutVertically(); c.url = page("tasks"); line(c, t.title, 13, "medium", C.ink); if (note) line(c, note, 10.5, t.urgent || late ? "semibold" : "regular", t.urgent || late ? C.red : C.soft); },
    (s) => {
      const stuck = t.status === "stuck", on = t.status === "doing", p = pill(s, STATUS[t.status], stuck ? C.red : on ? C.pearInk : C.ink, stuck ? C.redTint : on ? C.pearTint : C.line);
      if (p.setAction) p.setAction(on ? "החזרה ללא התחילה" : "העברה לבעבודה", { id: `${on ? "todo" : "doing"}:${t.id}` }); else p.url = self("task=" + t.id);
    },
  ]);
}
function tasksPart(w, d, max, gap = 8) {
  const t = tasksOf(d); if (!d.tasks) return;
  if (!t) return line(w, "המשימות לא נטענו", 13, "regular", C.soft);
  if (!t.list.length) { const s = line(w, "אין משימות פתוחות", 13, "medium", C.soft); s.url = page("tasks"); return; }
  t.list.slice(0, max).forEach((x, i) => { if (i) w.addSpacer(gap); taskRow(w, x, d); });
}
function meetingRow(parent, m, d) {
  const now = m.at <= Date.now();
  const s = row(parent, [
    (s) => { const b = s.addStack(); b.size = new Size(3, 30); b.cornerRadius = 1.5; b.backgroundColor = C.pear; },
    (s) => { const c = s.addStack(); c.layoutVertically(); line(c, m.brand, 13, "semibold", C.ink); line(c, m.type || `${m.min} דקות`, 10.5, "regular", C.soft); },
    (s) => text(s, when(m, d), 12, "semibold", now ? C.pearInk : C.ink),
  ]);
  s.url = page("meetings");
}
function meetingsPart(w, d, max, gap = 8) {
  const m = meetingsOf(d); if (!d.meetings) return;
  if (!m) return line(w, "הפגישות לא נטענו", 13, "regular", C.soft);
  if (!m.length) { const s = line(w, "אין פגישות קרובות", 13, "medium", C.soft); s.url = page("meetings"); return; }
  m.slice(0, max).forEach((x, i) => { if (i) w.addSpacer(gap); meetingRow(w, x, d); });
}
const label = (w, value, room) => { line(w, value, 11, "semibold", C.soft).url = page(room); w.addSpacer(6); };
function numbers(w, d) {
  const t = tasksOf(d), n = d.tried && !d.tried.failed ? d.tried : null, list = [];
  if (t) list.push([t.today, "להיום", "tasks"], [t.late, "באיחור", "tasks"]);
  if (n) list.push([n.today, "מדידות היום", "analytics"], [n.week, "מדידות השבוע", "analytics"]);
  if (!list.length) return false;
  row(w, list.map(([value, name, room]) => (s) => {
    const b = box(s, C.card, 12, [8, 4, 8, 4]); b.url = page(room);
    for (const [v, size, weight, color] of [[value, 19, "bold", name === "באיחור" && value ? C.red : C.ink], [name, 10, "regular", C.soft]]) { const r = b.addStack(); r.addSpacer(); const x = text(r, v, size, weight, color); x.centerAlignText(); r.addSpacer(); }
  }), { gap: 6 });
  return true;
}

function small(w, d, focus) {
  const t = tasksOf(d), m = meetingsOf(d), n = d.tried && !d.tried.failed ? d.tried : null;
  const what = focus || (t ? "tasks" : m ? "meetings" : n ? "analytics" : "tasks");
  w.url = page(what);
  const top = (name) => row(w, [(s) => logo(s, 24, C.ink), fill, (s) => text(s, name, 12, "semibold", C.soft)], { gap: 0 });
  if (what === "meetings") {
    top("פגישות"); w.addSpacer();
    const x = m?.[0];
    if (!x) return line(w, m ? "אין פגישות קרובות" : "אין נתונים", 15, "semibold", C.ink, 2);
    line(w, when(x, d), 20, "bold", C.ink); line(w, x.brand, 14, "medium", C.ink); line(w, m.length > 1 ? `ועוד ${m.length - 1}` : x.type || `${x.min} דקות`, 11, "regular", C.soft);
  } else if (what === "analytics") {
    top("מדידות"); w.addSpacer();
    line(w, n ? n.today : "–", 38, "bold", C.ink); line(w, n ? `היום · ${n.week} השבוע` : "אין נתונים", 12, "medium", C.soft);
  } else {
    top("משימות"); w.addSpacer();
    line(w, t ? t.open : "–", 38, "bold", C.ink);
    line(w, !t ? "אין נתונים" : t.late ? count(t.late, "אחת באיחור", "באיחור") : t.today ? count(t.today, "אחת להיום", "להיום") : t.open ? "פתוחות" : "הכול סגור", 12, "semibold", t?.late ? C.red : C.soft);
    if (t?.list[0]) { w.addSpacer(4); line(w, t.list[0].title, 11, "regular", C.ink); }
  }
}
function medium(w, d, focus) {
  const m = meetingsOf(d), both = !focus && tasksOf(d) && m?.length;
  if (focus === "meetings" || (!focus && !d.tasks && d.meetings)) { header(w, d, "פגישות"); w.addSpacer(7); meetingsPart(w, d, 3, 6); }
  else if (focus === "analytics" || (!d.tasks && !d.meetings)) { header(w, d, "מדידות"); w.addSpacer(); if (!numbers(w, d)) line(w, "אין נתונים", 13, "regular", C.soft); }
  else { both ? row(w, [(s) => logo(s, 28, C.ink), (s) => meetingRow(s, m[0], d)], { gap: 10 }) : header(w, d, "משימות"); w.addSpacer(both ? 10 : 7); tasksPart(w, d, both ? 2 : 3, 6); }
  w.addSpacer();
}
function large(w, d, focus, huge) {
  header(w, d, "PEAR"); w.addSpacer(12);
  if (numbers(w, d)) w.addSpacer(14);
  const meet = d.meetings && focus !== "tasks" && focus !== "analytics", task = d.tasks && focus !== "meetings";
  if (meet) { label(w, "פגישות", "meetings"); meetingsPart(w, d, focus ? (huge ? 9 : 5) : huge ? 4 : 2); w.addSpacer(12); }
  if (task) { label(w, "המשימות שלי", "tasks"); tasksPart(w, d, huge ? (meet ? 6 : 11) : (meet ? 3 : 6) - (tall ? 0 : 1), huge ? 10 : 8); }
  w.addSpacer();
}
function lock(w, d, focus) {
  const white = Color.white(), t = d && tasksOf(d), m = d && meetingsOf(d), next = m?.[0], n = d?.tried && !d.tried.failed ? d.tried : null;
  w.url = page(focus || "home");
  if (family === "accessoryInline") { w.addText(!d ? "PEAR" : focus === "analytics" && n ? `${n.today} מדידות היום` : next && focus !== "tasks" ? `${next.brand} ${when(next, d)}` : t ? count(t.open, "משימה פתוחה אחת", "משימות פתוחות") : "PEAR"); return; }
  if (family === "accessoryCircular") {
    w.addAccessoryWidgetBackground = true;
    const number = focus === "tasks" ? t?.open : focus === "meetings" ? m?.length : focus === "analytics" ? n?.today : undefined;
    const s = w.addStack(); s.layoutVertically(); s.centerAlignContent();
    if (number === undefined) { logo(s, 40, white); return; }
    const a = s.addStack(); a.addSpacer(); logo(a, 20, white); a.addSpacer(); const b = s.addStack(); b.addSpacer(); text(b, number, 18, "bold", white); b.addSpacer();
    return;
  }
  row(w, [(s) => logo(s, 42, white), (s) => {
    const c = s.addStack(); c.layoutVertically();
    const lines = !d ? ["PEAR Admin", "לפתיחת האדמין"] : focus === "analytics" && n ? [`${n.today} מדידות היום`, `${n.week} השבוע`]
      : next && focus !== "tasks" ? [next.brand, when(next, d), t && !focus ? count(t.open, "משימה פתוחה אחת", "משימות פתוחות") : next.type]
      : t && focus !== "meetings" ? [count(t.open, "משימה פתוחה אחת", "משימות פתוחות"), t.list[0]?.title] : ["PEAR Admin", "אין פגישות קרובות"];
    lines.filter(Boolean).forEach((v, i) => line(c, v, i ? 12 : 14, i ? "regular" : "semibold", white));
  }], { gap: 8 });
}
function problem(w, message) {
  w.url = page("profile");
  row(w, [(s) => logo(s, 30, C.ink), fill], { gap: 0 }); w.addSpacer(); line(w, message, 13, "medium", C.ink, 5); w.addSpacer();
}
function draw(kind, d, error) {
  const w = new ListWidget(), focus = { "משימות": "tasks", "פגישות": "meetings", "מדידות": "analytics" }[String(args.widgetParameter || "").trim()];
  if (/^accessory/.test(kind)) lock(w, d, focus);
  else {
    w.backgroundColor = C.ground; w.setPadding(14, 16, 14, 16);
    if (error) problem(w, error.message);
    else if (kind === "small") small(w, d, focus); else if (kind === "medium") medium(w, d, focus); else large(w, d, focus, /^extraLarge/.test(kind));
  }
  const ends = (d && meetingsOf(d) || []).flatMap((m) => [m.at, m.at + m.min * 6e4]).filter((t) => t > Date.now());
  w.refreshAfterDate = new Date(Math.min(Date.now() + 15 * 6e4, ...ends));
  return w;
}

/* ── inside Scriptable: finishing a task, a look at the sizes, and the settings ── */
async function tell(title, message) { const a = new Alert(); a.title = title; if (message) a.message = message; a.addAction("סגירה"); await a.present(); }
async function taskMenu(id) {
  const d = await load(), t = tasksOf(d)?.list.find((x) => x.id === id);
  if (!t) return tell("המשימה כבר לא פתוחה");
  const a = new Alert(); a.title = t.title; a.message = "מה לעדכן?";
  const options = [["done", "סיימתי"], ["doing", "בעבודה"], ["waiting", "מחכה למישהו"], ["stuck", "נתקעה"], ["todo", "לא התחילה"]].filter(([s]) => s !== t.status);
  for (const [, name] of options) a.addAction(name); a.addCancelAction("ביטול");
  const picked = options[await a.presentSheet()]; if (!picked) return;
  const body = { status: picked[0] };
  if (body.status === "done") {
    const q = new Alert(); q.title = "מה בוצע?"; q.message = "כמה מילים. צילום מסך מצרפים באדמין."; q.addTextField("מה בוצע", ""); q.addAction("סיום המשימה"); q.addCancelAction("ביטול");
    if (await q.presentAlert() < 0) return;
    body.proof = q.textFieldValue(0);
  }
  await call("/task/" + id, body); await load(); await tell("עודכן", "הווידג'ט יתעדכן ברענון הבא שלו.");
}
/* webapp:// is how iOS opens an app that was added from Safari. Apple does not document it, and it drops the page's
   address, so the page is left with the server, where the app picks it up as it opens (admin.js). A phone that refuses
   it can go through the Shortcuts app or stay with Safari: the first tap asks, and the answer is kept. */
const APP = "webapp://" + BASE;
const how = () => has(OPEN) ? Keychain.get(OPEN) : null;
async function openAdmin(room) {
  if (how() === "safari") return Safari.open(BASE + "/#" + room);
  try { await call("/open", { room }, 4); } catch { /* the app still opens, on its last page */ }
  const go = () => Safari.open(how() === "shortcut" ? "shortcuts://run-shortcut?name=PEAR" : APP);
  go();
  if (how()) return;
  await new Promise((done) => Timer.schedule(2500, false, done));
  if (await openingMenu("האפליקציה של PEAR נפתחה?", "שאלה חד-פעמית, כדי לזכור מה עובד בטלפון הזה.", "כן, נפתחה") === "app") go();
}
async function openingMenu(title, message, first) {
  const a = new Alert(); a.title = title; a.message = message;
  a.addAction(first); a.addAction("לא, דרך קיצורי דרך"); a.addAction("לא, לפתוח ב-Safari"); a.addCancelAction("ביטול");
  const picked = ["app", "shortcut", "safari"][await a.presentAlert()];
  if (picked === "shortcut") {
    const s = new Alert(); s.title = "קיצור דרך בשם PEAR";
    s.message = "1. באפליקציה \"קיצורי דרך\" יוצרים קיצור חדש ומוסיפים את הפעולה \"פתיחת כתובות URL\".\n2. מדביקים בה את הכתובת. היא תועתק עכשיו.\n3. קוראים לקיצור PEAR באנגלית. מעכשיו הווידג'ט יפתח דרכו.";
    s.addAction("העתקה ופתיחת קיצורי דרך"); s.addCancelAction("ביטול");
    if (await s.presentAlert() < 0) return null;
    Pasteboard.copy(APP); Keychain.set(OPEN, picked); Safari.open("shortcuts://create-shortcut");
  } else if (picked) Keychain.set(OPEN, picked);
  return picked;
}
const SIZES = [["קטן", "small", "presentSmall"], ["בינוני", "medium", "presentMedium"], ["גדול", "large", "presentLarge"], ["ענק", "extraLargePortrait", "presentExtraLargePortrait"], ["ענק ב-iPad", "extraLarge", "presentExtraLarge"]];
async function menu() {
  const d = await load(), w = new ListWidget();
  const sizes = SIZES.filter(([, , how]) => typeof w[how] === "function" && (how !== "presentExtraLarge" || Device.isPad())), a = new Alert();
  a.title = "PEAR מחובר"; a.message = "עכשיו אפשר להוסיף ווידג'ט של Scriptable למסך הבית או למסך הנעילה, ולבחור בו את הסקריפט הזה.";
  for (const [name] of sizes) a.addAction("תצוגה: " + name);
  a.addAction("פתיחת האדמין"); a.addAction("איך הלחיצה נפתחת"); a.addAction("הצדדים הפוכים? להחליף"); a.addDestructiveAction("ניתוק המכשיר"); a.addCancelAction("סגירה");
  const i = await a.presentSheet(), n = sizes.length;
  if (i >= 0 && i < n) return draw(sizes[i][1], d)[sizes[i][2]]();
  if (i === n) return openAdmin("home");
  if (i === n + 1) return openingMenu("מה לפתוח בלחיצה על הווידג'ט?", "", "את האפליקציה במסך הבית");
  if (i === n + 2) { flipped ? Keychain.remove(FLIP) : Keychain.set(FLIP, "1"); return tell("הוחלף", "אפשר להריץ שוב ולבדוק."); }
  if (i === n + 3) { forget(); return tell("נותק מהטלפון", "כדי לבטל גם בשרת, לוחצים \"ניתוק\" ב\"העמוד שלי\" באדמין."); }
}

if (config.runsInWidget || locked) {
  let d = null, error = null;
  try {
    const [status, id] = String(args.widgetAction?.id || "").split(":");
    if (id) { try { await call("/task/" + id, { status }); } catch (e) { if (e.lost) throw e; } }
    d = await load();
  } catch (e) { error = e; }
  Script.setWidget(draw(family || "small", d, error));
} else {
  try { const { task: id, open } = args.queryParameters || {}; await (open ? openAdmin(open) : id ? taskMenu(id) : menu()); } catch (e) { await tell("PEAR", e.message); }
}
