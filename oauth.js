/* The consent page of the Claude connector (lib/oauth.js). Uses the admin's own sign-in. */
(() => {
  const SUPABASE_URL = "https://jyhilackhdjwkiiijtad.supabase.co";
  const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imp5aGlsYWNraGRqd2tpaWlqdGFkIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODQ5OTQ5NDIsImV4cCI6MjEwMDU3MDk0Mn0.GXA5lGSlGD6W2jIHScL14KQrZu4ck2Gvtk43ztNvXgE";
  const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  const $ = (id) => document.getElementById(id);
  const query = Object.fromEntries(new URLSearchParams(location.search));
  const show = (text, ...ids) => {
    $("text").textContent = text;
    for (const id of ["signin", "retry", "yes", "off"]) $(id).hidden = !ids.includes(id);
  };

  async function call(step, body) {
    const token = (await sb.auth.getSession()).data.session?.access_token;
    if (!token) return { status: 401 };
    const res = await fetch("/api/admin/oauth/" + step, { method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token }, body: JSON.stringify(body || {}) });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  }

  async function check() {
    show("רגע, בודק את הכניסה.");
    try {
      const { status, body } = await call("check", query);
      if (status === 401 || body?.error === "second_factor") return show("קודם נכנסים לאדמין בדפדפן הזה, כולל האימות בפנים או בטביעת אצבע, ואז חוזרים לכאן.", "signin", "retry");
      if (status === 403) return show("את החיבור יכול לאשר רק בעלים של האדמין.");
      if (status !== 200) return show("בקשת החיבור אינה תקינה. מתחילים אותה שוב מתוך Claude.");
      const host = new URL(query.redirect_uri).host;
      show(`${host} מבקש לקרוא, להוסיף ולעדכן משימות ב-PEAR. מאשרים רק אם התחלתם את החיבור עכשיו בעצמכם.`, "yes", "off");
    } catch { show("הבדיקה לא הצליחה. אפשר לנסות שוב.", "retry"); }
  }

  $("retry").addEventListener("click", check);
  $("yes").addEventListener("click", async () => {
    $("yes").disabled = true;
    const { body } = await call("approve", query).catch(() => ({}));
    if (body?.redirect) return location.assign(body.redirect);
    $("yes").disabled = false;
    show("האישור לא הצליח. אפשר לנסות שוב.", "retry");
  });
  $("off").addEventListener("click", async () => {
    const { status } = await call("disconnect").catch(() => ({}));
    show(status === 200 ? "כל החיבורים נותקו." : "הניתוק לא הצליח. אפשר לנסות שוב.", "yes", "off");
  });
  check();
})();
