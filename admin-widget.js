/* =============================================================================
   PEAR · Admin - iPhone widgets, in the personal page
   Connecting asks for the passkey, then hands over a short script with a one-time code to paste into Scriptable.
   The script is kept in memory only, and is gone when the window closes.
   ============================================================================= */
window.PearWidget = ({ api, esc, sheet, token }) => {
  const STORE = "https://apps.apple.com/app/scriptable/id1405459188", passkey = PearPasskey.again(token);
  const seen = (d) => d ? new Intl.DateTimeFormat("he-IL", { timeZone: "Asia/Jerusalem", day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(d)) : "";

  const FRAME = `<svg viewBox="0 0 64 64"><path d="M6 18V12a6 6 0 0 1 6-6h6M46 6h6a6 6 0 0 1 6 6v6M58 46v6a6 6 0 0 1-6 6h-6M18 58h-6a6 6 0 0 1-6-6v-6"/></svg>`;
  function connect(done) {
    passkey.prepare();
    sheet.body.innerHTML = `<div class="ask"><div class="ask__art" aria-hidden="true">${FRAME}<img src="pear-logo.png" alt=""><svg class="ask__tick" viewBox="0 0 64 64"><path d="M20 33l8.5 8.5L45 24"/></svg></div>
      <h2><bdi>PEAR Admin</bdi> רוצה להשתמש בפסקי שלך</h2><p>כדי לחבר ווידג'ט לטלפון הזה</p>
      <p class="ask__note" role="status"></p>
      <button type="button" class="dash-btn is-primary ask__go">אישור עם פסקי</button><button type="button" class="ask__no">ביטול</button></div>`;
    sheet.open("חיבור ווידג'ט");
    const root = sheet.body.firstElementChild, go = root.querySelector(".ask__go"), note = root.querySelector(".ask__note");
    go.focus({ preventScroll: true }); root.querySelector(".ask__no").onclick = () => sheet.close();
    go.onclick = async () => {
      go.disabled = true; note.classList.remove("is-bad"); note.textContent = "ממתין לאימות במכשיר…"; root.classList.add("is-checking");
      try {
        const { script } = await api("/widget", { response: await passkey.answer() });
        if (!root.isConnected) return;
        root.classList.replace("is-checking", "is-passed"); note.textContent = "אומת";
        await new Promise((r) => setTimeout(r, matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 650));
        if (root.isConnected) steps(script, done);
      } catch (err) {
        if (!root.isConnected) return;
        root.classList.remove("is-checking"); note.textContent = passkey.why(err); note.classList.add("is-bad"); go.disabled = false; go.textContent = "ניסיון נוסף"; passkey.prepare();
      }
    };
  }
  function steps(script, done) {
    sheet.body.innerHTML = `<div class="ask ask--widget"><h2>עוד רגע הווידג'ט מוכן</h2><p>הקוד מתאים לטלפון אחד, ותקף ל-30 דקות.</p>
      <ol class="ask__steps">
        <li><div>להעתיק את הקוד<button type="button" class="dash-btn is-primary" data-copy>העתקה</button></div></li>
        <li><div>לפתוח סקריפט חדש ב-Scriptable<a class="dash-btn" href="scriptable:///add">פתיחה</a></div></li>
        <li><div>להדביק שם, לקרוא לסקריפט PEAR וללחוץ על ההפעלה בפינה</div></li>
        <li><div>במסך הבית או הנעילה: הוספת ווידג'ט, Scriptable, ואז לחיצה ארוכה עליו ובחירת PEAR</div></li>
      </ol>
      <p class="ask__note" role="status"></p><button type="button" class="ask__no">סיימתי</button></div>`;
    const root = sheet.body.firstElementChild, copy = root.querySelector("[data-copy]"), note = root.querySelector(".ask__note");
    copy.focus({ preventScroll: true });
    copy.onclick = async () => {
      try { await navigator.clipboard.writeText(script); copy.textContent = "הועתק"; note.textContent = ""; note.classList.remove("is-bad"); }
      catch { note.textContent = "ההעתקה לא הצליחה. אפשר לנסות שוב."; note.classList.add("is-bad"); }
    };
    root.querySelector(".ask__no").onclick = () => { sheet.close(); done(); };
  }

  function card(root) {
    let data = null, text = "", bad = false;
    const draw = () => {
      const phones = data?.phones || [];
      root.innerHTML = `<h2 class="card__title">ווידג'טים ל-iPhone</h2>
        <p>המשימות, הפגישות והמדידות במסך הבית ובמסך הנעילה, דרך האפליקציה החינמית <a href="${STORE}" target="_blank" rel="noopener">Scriptable</a>. מתקינים אותה ואז מחברים מכאן, מהטלפון עצמו.</p>
        ${phones.length ? `<ul class="phones">${phones.map((p) => `<li><span><b><bdi>${esc(p.device || "iPhone")}</bdi></b><small>עדכון אחרון: ${esc(seen(p.last_seen_at))}</small></span><button type="button" class="dash-btn" data-off="${esc(p.id)}">ניתוק</button></li>`).join("")}</ul>` : ""}
        ${data?.preview ? "<p>החיבור יעבוד רק באדמין האמיתי. לתצוגה המקדימה אין גישה מהטלפון בלי כניסה ל-Vercel.</p>" : ""}
        <div class="push__do"><button type="button" class="dash-btn${phones.length ? "" : " is-primary"}" data-connect${data ? "" : " disabled"}>${phones.length ? "חיבור טלפון נוסף" : "חיבור ווידג'ט"}</button></div>
        <p class="push__say${bad ? " is-bad" : ""}" role="status">${esc(text)}</p>`;
    };
    const load = async () => { try { data = await api("/widget?_=" + Date.now()); text = ""; bad = false; } catch (err) { text = err.message; bad = true; } draw(); };
    root.onclick = async (e) => {
      if (e.target.closest("[data-connect]")) return connect(load);
      const off = e.target.closest("[data-off]"); if (!off || !confirm("לנתק את הטלפון? הווידג'ט יפסיק להתעדכן מיד.")) return;
      off.disabled = true;
      try { data.phones = (await api("/widget/off", { id: off.dataset.off })).phones; text = "הטלפון נותק."; bad = false; } catch (err) { text = err.message; bad = true; }
      draw();
    };
    draw(); load();
  }
  return { card };
};
