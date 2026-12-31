/* =============================================================================
   PEAR · Admin - notifications on this device
   ask()    the first visit from a phone: our own card first, the system's question only after its button
   card()   the same choice, later, in the personal page
   On an iPhone the system allows notifications only to a site added to the home screen.
   ============================================================================= */
window.PearPush = ({ api, esc, email, sheet, busy }) => {
  const KINDS = { tasks: ["משימות", "משימה חדשה, הערה, או משימה שהסתיימה או נתקעה"], meetings: ["פגישות", "פגישה חדשה, ותזכורת לפני שהיא מתחילה"], daily: ["עדכון יומי", "בבוקר, בצהריים ובערב: מה היום, איך מתקדם וסיכום"] };
  const ASKED = "pear_push_asked", MINE = "pear_push_kinds:" + email;
  const store = { get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }, set(k, v) { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch { /* private window */ } } };
  const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const installed = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  const phone = matchMedia("(pointer: coarse)").matches;
  const able = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const bytes = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  const same = (a, b) => a && a.byteLength === b.length && new Uint8Array(a).every((x, i) => x === b[i]);

  let key = null, sub = null, kinds = null;             // kinds: what this device gets for this person, null when off
  const serverKey = async () => key = key || bytes((await api("/push")).key);
  const register = async () => { await navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }); return navigator.serviceWorker.ready; };
  const state = () => !able ? (apple && !installed ? "install" : "never") : Notification.permission === "denied" ? "blocked" : kinds ? "on" : "off";

  async function send(want) {
    const j = sub.toJSON();
    kinds = (await api("/push", { endpoint: j.endpoint, keys: j.keys, kinds: want })).kinds;
    store.set(MINE, kinds);
  }
  /** Must be called straight from a tap: the system's question is refused otherwise. */
  async function enable(want = Object.keys(KINDS)) {
    const answer = await Notification.requestPermission();
    if (answer !== "granted") throw new Error(answer === "denied" ? "ההתראות נחסמו. אפשר לאשר אותן בהגדרות המכשיר, תחת PEAR Admin או הדפדפן." : "לא ניתן אישור להתראות.");
    const k = await serverKey(), reg = await register();
    sub = await reg.pushManager.getSubscription();
    if (sub && !same(sub.options.applicationServerKey, k)) { await sub.unsubscribe(); sub = null; }
    try { sub = sub || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: k }); }
    catch { throw new Error("הדפדפן לא הצליח להפעיל התראות. אפשר לנסות שוב."); }
    await send(want);
  }
  async function disable() {
    if (sub) { await api("/push/off", { endpoint: sub.endpoint }); await sub.unsubscribe().catch(() => {}); }
    sub = null; kinds = null; store.set(MINE, null);
  }

  /* Every visit: the address may have changed, and the last person to agree on this device may be another one. */
  const ready = (async () => {
    const want = store.get(MINE);
    if (!able || Notification.permission !== "granted" || !want) return;
    try { await enable(want); } catch { /* the page's card shows it as off */ }
  })();

  /* ── the card of the first visit ── */
  const STEPS = `<ol class="ask__steps"><li><span>ללחוץ על כפתור השיתוף <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V3.5M8 7l4-4 4 4M7 10.5H5.5v10h13v-10H17"/></svg></span></li><li><span>לבחור "הוספה למסך הבית"</span></li><li><span>לפתוח את PEAR Admin מהאייקון החדש</span></li></ol>`;
  const BELL = `<svg class="ask__bell" viewBox="0 0 64 64"><path d="M32 12a14 14 0 0 1 14 14c0 12 5 15 5 18H13c0-3 5-6 5-18a14 14 0 0 1 14-14zM27 50.5a5.5 5.5 0 0 0 10 0"/></svg>`;
  async function ask() {
    await ready;
    const how = state();
    if (!phone || store.get(ASKED) || !["off", "install"].includes(how)) return;
    try { await serverKey(); } catch { return; }          // the server is not ready to send: nothing to ask for
    if (busy()) return;
    store.set(ASKED, true);
    sheet.body.innerHTML = `<div class="ask"><div class="ask__art" aria-hidden="true">${BELL}<svg class="ask__tick" viewBox="0 0 64 64"><path d="M20 33l8.5 8.5L45 24"/></svg></div>
      <h2><bdi>PEAR Admin</bdi> ${how === "install" ? "כאפליקציה בטלפון" : "רוצה לשלוח לך התראות"}</h2>
      <p>${how === "install" ? "ב-iPhone וב-iPad אפשר לקבל התראות רק אחרי שמוסיפים את האדמין למסך הבית." : "משימה חדשה, פגישה שמתקרבת ועדכון קצר בבוקר, בצהריים ובערב."}</p>
      ${how === "install" ? STEPS : `<p class="ask__note" role="status"></p><button type="button" class="dash-btn is-primary ask__go">הפעלת התראות</button>`}
      <button type="button" class="ask__no">${how === "install" ? "הבנתי" : "לא עכשיו"}</button></div>`;
    sheet.open(how === "install" ? "הוספה למסך הבית" : "הפעלת התראות");
    const root = sheet.body.firstElementChild, go = root.querySelector(".ask__go"), note = root.querySelector(".ask__note");
    root.querySelector(".ask__no").onclick = () => sheet.close();
    if (go) go.onclick = async () => {
      go.disabled = true; note.classList.remove("is-bad"); note.textContent = "ממתין לאישור במכשיר…";
      try {
        await enable(); if (!root.isConnected) return;
        root.classList.add("is-passed"); note.textContent = "ההתראות הופעלו";
        setTimeout(() => { if (root.isConnected) sheet.close(); }, 1100);
      } catch (err) { note.textContent = err.message; note.classList.add("is-bad"); go.disabled = Notification.permission === "denied"; }
    };
  }

  /* ── the card in the personal page ── */
  function card(root) {
    let text = "", bad = false;
    const draw = () => {
      const s = state();
      root.innerHTML = `<h2 class="card__title">התראות במכשיר הזה</h2>${{
        never: "<p>הדפדפן הזה לא תומך בהתראות.</p>",
        install: `<p>ב-iPhone וב-iPad אפשר לקבל התראות רק אחרי שמוסיפים את האדמין למסך הבית:</p>${STEPS}`,
        blocked: "<p>ההתראות חסומות. אפשר לאשר אותן בהגדרות המכשיר, תחת PEAR Admin או הדפדפן, ולפתוח שוב את העמוד.</p>",
        off: `<p>משימה חדשה, פגישה שמתקרבת ועדכון קצר בבוקר, בצהריים ובערב.</p><div class="push__do"><button type="button" class="dash-btn is-primary" data-push="on">הפעלת התראות</button></div>`,
        on: `<div class="push__kinds">${Object.entries(KINDS).map(([k, [name, what]]) => `<label class="switch"><input type="checkbox" value="${k}"${kinds?.includes(k) ? " checked" : ""}><span>${name}<small>${what}</small></span></label>`).join("")}</div>
          <div class="push__do"><button type="button" class="dash-btn" data-push="test">שליחת התראת ניסיון</button><button type="button" class="dash-btn" data-push="off">כיבוי</button></div>`,
      }[s]}<p class="push__say${bad ? " is-bad" : ""}" role="status">${esc(text)}</p>`;
    };
    const run = async (what, done) => {
      text = ""; bad = false; root.querySelectorAll("button, input").forEach((b) => { b.disabled = true; });
      try { await what(); text = done; } catch (err) { text = err.message; bad = true; }
      draw();
    };
    root.onclick = (e) => {
      const act = e.target.closest("[data-push]")?.dataset.push;
      if (act === "on") run(() => enable(), "ההתראות הופעלו.");
      if (act === "off") run(disable, "ההתראות כבויות.");
      if (act === "test") run(() => api("/push/test", { endpoint: sub.endpoint }), "נשלחה. היא אמורה להופיע תוך כמה שניות.");
    };
    root.onchange = () => { const want = [...root.querySelectorAll("input:checked")].map((i) => i.value); run(() => send(want), "נשמר."); };
    draw(); ready.then(draw);
    if (able) serverKey().catch((err) => { if (state() === "off") { text = err.message; bad = true; draw(); } });
  }
  return {
    ask, card,
    /* Signing out silences the device; the same person signing in again turns it back on. */
    async leave() { if (sub) await Promise.race([api("/push/off", { endpoint: sub.endpoint }).catch(() => {}), new Promise((r) => setTimeout(r, 2000))]); },
  };
};
