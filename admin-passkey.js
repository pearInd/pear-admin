/* The second check at sign-in, in the browser: ask the device for a face or a fingerprint, register
   a device, and the security sheet. The server (lib/second-factor.js) decides; nothing here opens anything. */
(() => {
  const toBuf = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  const to64 = (b) => { let s = ""; new Uint8Array(b).forEach((x) => { s += String.fromCharCode(x); }); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
  const listed = (l) => (l || []).map((k) => ({ ...k, id: toBuf(k.id), transports: k.transports?.length ? k.transports : undefined }));
  const LATE_MS = 4 * 60_000;                      // the server lets a step live five minutes
  const FACE = `<svg class="pk-art" viewBox="0 0 64 64" aria-hidden="true"><path class="pk-frame" d="M6 18V12a6 6 0 0 1 6-6h6M46 6h6a6 6 0 0 1 6 6v6M58 46v6a6 6 0 0 1-6 6h-6M18 58h-6a6 6 0 0 1-6-6v-6"/><path d="M23 25v4M41 25v4M32 25v9l-3 2M23 43c5 4 13 4 18 0"/></svg>`;
  const X = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>`;

  const supported = () => Boolean(window.PublicKeyCredential && navigator.credentials?.get);
  function deviceName() {
    const ua = navigator.userAgent;
    return /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? "iPad" : /Android/.test(ua) ? "Android"
      : /Macintosh/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /CrOS/.test(ua) ? "Chromebook" : "מחשב";
  }
  const why = (err) => err?.name === "NotAllowedError" ? "האימות בוטל או שעבר הזמן. אפשר לנסות שוב."
    : err?.name === "InvalidStateError" ? "המכשיר הזה כבר רשום."
    : err?.name === "SecurityError" ? "הדפדפן לא מאפשר אימות בכתובת הזאת."
    : err?.shown ? err.message : "האימות לא הצליח. אפשר לנסות שוב.";

  async function ask(o) {
    const c = await navigator.credentials.get({ publicKey: { ...o, challenge: toBuf(o.challenge), allowCredentials: listed(o.allowCredentials) } }), r = c.response;
    return { id: c.id, rawId: to64(c.rawId), type: c.type, clientExtensionResults: {}, authenticatorAttachment: c.authenticatorAttachment || undefined,
      response: { clientDataJSON: to64(r.clientDataJSON), authenticatorData: to64(r.authenticatorData), signature: to64(r.signature), userHandle: r.userHandle ? to64(r.userHandle) : undefined } };
  }
  async function make(o) {
    const c = await navigator.credentials.create({ publicKey: { ...o, challenge: toBuf(o.challenge), user: { ...o.user, id: toBuf(o.user.id) }, excludeCredentials: listed(o.excludeCredentials) } }), r = c.response;
    return { id: c.id, rawId: to64(c.rawId), type: c.type, clientExtensionResults: {}, authenticatorAttachment: c.authenticatorAttachment || undefined,
      response: { clientDataJSON: to64(r.clientDataJSON), attestationObject: to64(r.attestationObject), transports: r.getTransports?.() || [] } };
  }

  /* One step of the server's. A refusal carries the server's own words. */
  const caller = (token) => async (path, body = {}) => {
    let res;
    try {
      res = await fetch("/api/admin/passkey/" + path, { method: "POST", cache: "no-store", headers: { "Content-Type": "application/json", Authorization: `Bearer ${await token()}` }, body: JSON.stringify(body) });
    } catch { throw Object.assign(new Error("אין חיבור לשרת. אפשר לנסות שוב."), { shown: true }); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(res.status === 429 && !data.message ? "יותר מדי ניסיונות. אפשר לנסות שוב בעוד דקה." : data.message || "האימות לא הצליח. אפשר לנסות שוב."), { shown: true, status: res.status, code: data.error });
    return data;
  };

  /* Options are asked for ahead of the tap: Safari opens the face check only straight from a touch. */
  function ready(get) {
    let at = 0, wait = null;
    const load = () => { at = Date.now(); wait = get(); wait.catch(() => { at = 0; }); return wait; };
    return { load, take: async () => { const o = await (wait && Date.now() - at < LATE_MS && at ? wait : load()); at = 0; return o; } };
  }

  /* ── The screen between the password and the dashboard ── */
  function gate({ root, token, email, onPass, onLeave }) {
    const call = caller(token), esc = (v) => String(v).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
    root.innerHTML = `<div class="login-view"><div class="login-card pk-card" dir="rtl">
      <img class="login-logo" src="pear-logo.png" alt="" width="36" height="52"><div class="login-brand">PEAR</div>
      <div class="pk-body" id="pkBody" aria-live="polite"><i class="sk pk-wait"></i></div>
      <button type="button" class="login-back" id="pkLeave">יציאה מהחשבון</button></div></div>`;
    const card = root.querySelector(".pk-card"), body = card.querySelector("#pkBody");
    const alive = () => card.isConnected;
    card.querySelector("#pkLeave").onclick = onLeave;
    const show = (html) => { if (!alive()) return false; body.innerHTML = `<div class="pk-step">${html}<p class="login-error" role="alert" hidden></p></div>`; return true; };
    const fail = (err) => { const p = body.querySelector(".login-error"); if (p) { p.textContent = why(err); p.hidden = false; } };
    async function during(btn, work) {
      const p = body.querySelector(".login-error"); p.hidden = true; btn.disabled = true; btn.classList.add("is-busy"); card.classList.add("is-checking");
      try { await work(); } catch (err) { fail(err); } finally { btn.disabled = false; btn.classList.remove("is-busy"); card.classList.remove("is-checking"); }
    }
    async function passed({ until }) {
      card.classList.add("is-passed");
      await new Promise((r) => setTimeout(r, matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 450));
      if (alive()) onPass(until);
    }

    function askStep() {
      const step = ready(() => call("options"));
      if (!show(`${FACE}<h1>אימות נוסף</h1><p class="login-hint">כדי להיכנס צריך גם פנים, טביעת אצבע או קוד הנעילה של המכשיר.</p>
        <button type="button" class="dash-btn login-submit" id="pkGo">כניסה עם המכשיר</button>
        <details class="pk-help"><summary>מכשיר אחר, או מכשיר שאבד</summary><p>במחשב שלא נרשם אפשר לבחור בחלון שנפתח בטלפון, ולסרוק איתו את הקוד. אם המכשיר אבד, מנהל אחר יכול לאפס אותו במסך "אבטחה", ואז נרשמים מחדש עם קוד למייל.</p></details>`)) return;
      step.load().catch(() => {});
      const go = body.querySelector("#pkGo"); go.focus({ preventScroll: true });
      go.onclick = () => during(go, async () => {
        const { options } = await step.take();
        let response; try { response = await ask(options); } catch (err) { step.load().catch(() => {}); throw err; }
        try { await passed(await call("verify", { response })); } catch (err) { step.load().catch(() => {}); throw err; }
      });
    }

    function introStep() {
      if (!show(`${FACE}<h1>רישום המכשיר</h1><p class="login-hint">מעכשיו נכנסים עם סיסמה וגם עם פנים או טביעת אצבע. רושמים פעם אחת, עם קוד שיישלח אל <b dir="ltr">${esc(email)}</b>.</p>
        <button type="button" class="dash-btn login-submit" id="pkSend">שליחת קוד למייל</button>`)) return;
      const btn = body.querySelector("#pkSend");
      btn.onclick = () => during(btn, async () => { try { await call("code"); } catch (err) { if (err.code !== "wait") throw err; } codeStep(); });
    }

    function codeStep() {
      if (!show(`<h1>הקוד מהמייל</h1><p class="login-hint">שלחנו קוד בן 8 ספרות אל <b dir="ltr">${esc(email)}</b>. כדאי לבדוק גם בספאם.</p>
        <form class="pk-form" novalidate><input id="pkCode" aria-label="קוד" inputmode="numeric" autocomplete="one-time-code" maxlength="12" dir="ltr" placeholder="00000000">
        <button type="submit" class="dash-btn login-submit">המשך</button></form>
        <button type="button" class="login-back" id="pkAgain">שליחת קוד חדש</button>`)) return;
      const input = body.querySelector("#pkCode"), form = body.querySelector("form"); input.focus({ preventScroll: true });
      form.onsubmit = (e) => { e.preventDefault(); during(form.querySelector("button"), async () => {
        const { options } = await call("enroll/options", { code: input.value });
        faceStep(options);
      }); };
      const again = body.querySelector("#pkAgain");
      again.onclick = () => during(again, async () => { await call("code"); input.value = ""; again.textContent = "נשלח קוד חדש"; });
    }

    function faceStep(options) {
      if (!show(`${FACE}<h1>הקוד נכון</h1><p class="login-hint">נשאר לאשר על המכשיר הזה, עם פנים או טביעת אצבע.</p>
        <button type="button" class="dash-btn login-submit" id="pkMake">רישום המכשיר הזה</button><button type="button" class="login-back" id="pkRestart">התחלה מחדש</button>`)) return;
      const btn = body.querySelector("#pkMake"); btn.focus({ preventScroll: true });
      body.querySelector("#pkRestart").onclick = introStep;
      btn.onclick = () => during(btn, async () => { const response = await make(options); await passed(await call("enroll", { response, name: deviceName() })); });
    }

    async function start() {
      try {
        const s = await call("state");
        if (s.verified) return alive() && onPass(s.until);
        if (!supported()) return show(`<h1>הדפדפן לא מתאים</h1><p class="login-hint">הדפדפן הזה לא תומך בכניסה עם פנים או טביעת אצבע. אפשר לפתוח את האדמין ב-Safari או ב-Chrome.</p>`);
        s.registered ? askStep() : introStep();
      } catch (err) {
        if (!alive()) return;
        if (err.code === "forbidden") return onPass(null);          // no access at all: the dashboard asks the server and says so
        if (err.status === 401) return onLeave();
        show(`<h1>האימות לא נטען</h1><button type="button" class="dash-btn login-submit" id="pkRetry">ניסיון נוסף</button>`); fail(err);
        body.querySelector("#pkRetry").onclick = start;
      }
    }
    return start();
  }

  /* ── The security sheet: my devices, and a colleague's lost one ── */
  function room({ sheet, token, esc, nameOf }) {
    const call = caller(token);
    let data = null;
    const say = (text, bad) => { const p = sheet.body.querySelector("[data-pk-say]"); if (p) { p.textContent = text; p.classList.toggle("is-bad", !!bad); } };
    const day = (t) => new Date(t).toLocaleDateString("he-IL", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Jerusalem" });
    /* Changing who can get in asks for the face again, however recent the sign-in. */
    async function sure(work) {
      try { return await work(); } catch (err) {
        if (err.code !== "fresh_needed") throw err;
        const { options } = await call("options"); await call("verify", { response: await ask(options) });
        return work();
      }
    }
    function draw() {
      sheet.body.innerHTML = `<header class="sheet__head"><div><h2>אבטחה</h2><p>הכניסה היא עם סיסמה וגם עם אחד מהמכשירים האלה</p></div><button type="button" class="sheet__close" data-pk="close" aria-label="סגירה">${X}</button></header>
        <div class="sheet__scroll"><p class="meet__hint" role="status" data-pk-say></p>
        <h3 class="pk-title">המכשירים שלי</h3><ul class="pk-list">${data.devices.map((d) => `<li><div><b dir="auto">${esc(d.name)}</b><span>${d.current ? "נכנסת איתו עכשיו, " : ""}נרשם ב-${day(d.created)}</span></div>${data.devices.length > 1 ? `<button type="button" class="dash-btn" data-pk="remove" data-id="${esc(d.id)}">הסרה</button>` : ""}</li>`).join("")}</ul>
        <button type="button" class="dash-btn is-primary" data-pk="add">הוספת מכשיר</button>
        <p class="meet__hint">כדאי לרשום לפחות שניים, למשל טלפון ומחשב. כך אפשר להיכנס גם אם אחד אבד.</p>
        ${data.others.length ? `<div class="detail__part"><h3 class="pk-title">למישהו אחר אבד המכשיר</h3><p class="meet__hint">איפוס מוחק את המכשירים שלו. בכניסה הבאה הוא יירשם מחדש עם קוד למייל שלו.</p><ul class="pk-list">${data.others.map((e) => `<li><div><b dir="auto">${esc(nameOf(e))}</b><span dir="ltr">${esc(e)}</span></div><button type="button" class="dash-btn" data-pk="reset" data-email="${esc(e)}">איפוס</button></li>`).join("")}</ul></div>` : ""}</div>`;
    }
    const load = async () => { data = await call("devices"); draw(); };
    sheet.body.addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-pk]"); if (!btn) return;
      const what = btn.dataset.pk;
      if (what === "close") return sheet.close();
      if (what === "remove" && !confirm("להסיר את המכשיר? אי אפשר יהיה להיכנס איתו.")) return;
      if (what === "reset" && !confirm(`לאפס את המכשירים של ${btn.dataset.email}?`)) return;
      btn.disabled = true; say("");
      try {
        if (what === "add") {
          const { options } = await sure(() => call("enroll/options"));
          await call("enroll", { response: await make(options), name: deviceName() }); await load(); say("המכשיר נוסף.");
        } else if (what === "remove") { await sure(() => call("remove", { id: btn.dataset.id })); await load(); say("המכשיר הוסר."); }
        else if (what === "reset") { await sure(() => call("reset", { email: btn.dataset.email })); say("המכשירים אופסו, ונשלחה הודעה במייל."); }
      } catch (err) { say(why(err), true); }
      if (btn.isConnected) btn.disabled = false;
    });
    return { async open() {
      sheet.body.innerHTML = `<header class="sheet__head"><div><h2>אבטחה</h2></div><button type="button" class="sheet__close" data-pk="close" aria-label="סגירה">${X}</button></header><div class="sheet__scroll"><p class="meet__hint" role="status" data-pk-say>טוען…</p></div>`;
      sheet.open("אבטחה");
      try { await load(); } catch (err) { say(why(err), true); }
    } };
  }

  /* One more check, for one thing: `answer()` asks the device and hands back what the server verifies. */
  function again(token) {
    const step = ready(() => caller(token)("options"));
    return { prepare: () => { step.load().catch(() => {}); }, answer: async () => ask((await step.take()).options), why };
  }

  window.PearPasskey = { gate, room, again };
})();
