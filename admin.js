/* =============================================================================
   PEAR Admin Dashboard - client logic with Supabase Auth login gate
   -----------------------------------------------------------------------------
   • Login gate, two distinct steps — do not collapse them:
       AUTHENTICATION  signInWithPassword() against Supabase Auth. Runs browser →
         Supabase using the public anon key; our server is not involved. It only
         establishes WHO the caller is, and ANY Supabase Auth user in the project
         can pass it.
       AUTHORIZATION   GET /api/admin/whoami, which applies the ADMIN_EMAILS
         allowlist through the same requireAdminAuth used by every data route. A
         non-admin is signed straight back out.
   • On page load: getSession() → if valid session, skip to dashboard.
   • All data fetches carry a Bearer token; server verifies via getUser().
   -----------------------------------------------------------------------------
   SUPABASE SETTINGS - one-time manual configuration:

     1. Enable the email provider:
        Supabase Dashboard → Authentication → Providers → Email
        Password sign-in lives under this provider.

     2. Give each admin a password:
        Supabase Dashboard → Authentication → Users
        Sign-in now checks the Supabase account password. An admin who only ever
        used magic links has none set and cannot log in until one exists — either
        set it here, or have them use "Forgot password?" on the login form, which
        writes one through the admin API.

     3. Consider disabling public sign-ups:
        Supabase Dashboard → Authentication → Providers → Email → "Allow new
        users to sign up". Anyone who can sign up gets a valid session against
        the public anon key. ADMIN_EMAILS still refuses them at every data route,
        but leaving sign-ups off keeps strangers out of the Users table entirely.

     4. ADMIN_EMAILS (server env) is now the ONLY thing separating an admin from
        any other authenticated user. requireAdminAuth FAILS CLOSED when it is
        empty — every admin route answers 503 and the login form says admin
        access is not configured. It must be set in .env and in Vercel.

     NOTE: ADMIN_PASSWORDS is no longer read anywhere. The password lives hashed
     in Supabase Auth, which is also what makes the reset flow below meaningful.
   -----------------------------------------------------------------------------
   FORGOT PASSWORD - does NOT use Supabase's recovery email. The OTP is generated,
   stored and checked by our own server, mailed through Resend, and the password
   is written with the Supabase admin API. See the ADMIN PASSWORD RESET block in
   server.js. Nothing in this file ever sees the Resend key.

   Setup required for it to work:

     5. Server env: RESEND_API_KEY (transactional email) plus SUPABASE_URL and
        SUPABASE_SERVICE_ROLE_KEY (the admin API writes the new password). Set
        all three in .env locally AND in the Vercel project - without the
        Supabase pair, step 3 returns 503 and no password changes.

     6. Resend sender: the default from-address is onboarding@resend.dev, which
        Resend only delivers to the address that owns the Resend account. To mail
        both allowlisted admins, verify a domain at resend.com/domains and set
        RESEND_FROM to an address on it.

     7. Every address in PASSWORD_RESET_EMAILS must exist under Supabase →
        Authentication → Users, or step 3 has no account to update (404).

     8. Password rules are enforced SERVER-side in /api/auth/reset-password (min
        8, letters + digits). passwordProblem() below repeats them only so the
        admin gets the message without a round-trip.

   The reset and the login form now act on the SAME credential: the reset writes
   the Supabase account password via the admin API, and signInWithPassword()
   checks exactly that. (Until sign-in moved off ADMIN_PASSWORDS + magic link, a
   completed reset changed a credential the login gate never consulted.)
   ============================================================================= */
(() => {
  "use strict";

  /* Active project, confirmed 2026-07-27. The previous value pointed at project
     "nhkaiucbaauqetaidgoi", which is what produced the 401s on /api/admin/whoami:
     the server verified tokens against this project while the browser minted them
     against the old one. The server's SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY
     must name this SAME project ref, or the mismatch simply moves rather than
     being fixed. */
  const SUPABASE_URL = "https://jyhilackhdjwkiiijtad.supabase.co";

  /* anon public key for project jyhilackhdjwkiiijtad.
     Supabase Dashboard → Settings → API → Project API keys → "anon public".
     Verified 2026-07-27: role=anon, ref=jyhilackhdjwkiiijtad, expires 2036-07-25,
     and accepted by the live project (GET /auth/v1/settings → 200).

     Public by design — it ships to every browser and is safe in this file. Its
     power is bounded by row-level security, and for the dashboard additionally
     by the ADMIN_EMAILS allowlist the server enforces on every /api/admin route.
     Never put the service_role key here: that one bypasses RLS entirely.

     Must stay in step with SUPABASE_URL above AND with the server's
     SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY. A token minted here is verified
     there, so if the two name different projects every admin call 401s — which
     is exactly what the previous nhkaiucbaauqetaidgoi value caused. */
  const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imp5aGlsYWNraGRqd2tpaWlqdGFkIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODQ5OTQ5NDIsImV4cCI6MjEwMDU3MDk0Mn0.GXA5lGSlGD6W2jIHScL14KQrZu4ck2Gvtk43ztNvXgE";

  const adminSupabase = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

  /* Boot-time config sanity check. A mismatched project ref, a key that is not
     the anon key, or an expired key all surface at sign-in as an opaque 400,
     which is indistinguishable from a wrong password. Checking here names the
     real fault instead. Decodes only the PUBLIC anon JWT - no secret involved. */
  (function verifySupabaseConfig() {
    try {
      if (!window.supabase || typeof window.supabase.createClient !== "function") {
        console.error("[auth] the Supabase JS library did not load — check the CDN <script> in index.html.");
        return;
      }
      // Placeholder still in place: say exactly that, rather than letting it fall
      // through to a base64 decode failure that reads like a corrupt key.
      if (!SUPABASE_ANON_KEY || SUPABASE_ANON_KEY.startsWith("PASTE_ANON_KEY")) {
        console.error(
          "[auth] SUPABASE_ANON_KEY is not set. Sign-in cannot work until it is.\n" +
          "  Get it from: Supabase Dashboard → Settings → API → Project API keys → \"anon public\"\n" +
          "  for project jyhilackhdjwkiiijtad, then replace the placeholder near the top of admin.js.\n" +
          "  Use the anon key, never the service_role key."
        );
        return;
      }
      const claims = JSON.parse(atob(SUPABASE_ANON_KEY.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
      const urlRef = (SUPABASE_URL.match(/^https:\/\/([^.]+)\./) || [])[1];
      if (claims.role !== "anon") {
        console.error(`[auth] SUPABASE_ANON_KEY has role "${claims.role}", expected "anon". ` +
                      "Never ship a service_role key to the browser.");
      }
      if (claims.ref && urlRef && claims.ref !== urlRef) {
        console.error(`[auth] key/project mismatch: SUPABASE_URL points at "${urlRef}" but the ` +
                      `anon key belongs to "${claims.ref}". Every auth call will fail.`);
      }
      if (claims.exp && claims.exp * 1000 < Date.now()) {
        console.error("[auth] SUPABASE_ANON_KEY expired on " + new Date(claims.exp * 1000).toISOString());
      }
    } catch (err) {
      console.warn("[auth] could not decode SUPABASE_ANON_KEY:", err?.message || err);
    }
  })();

  /* ── Password reset ── Who may ask for a code is decided only by the server. */
  const RESET_COOLDOWN_SECONDS = 60;
  const PASSWORD_MIN_LENGTH    = 8;

  /* True while the reset view is on screen. onAuthStateChange → SIGNED_IN →
     showDashboard() would otherwise tear that view out from under the admin
     mid-flow if a background token refresh fired, leaving the password
     unchanged. Also guards the getSession() check in init(). */
  let recoveryInProgress = false;

  /* True between signInWithPassword() and the /api/admin/whoami answer.
     signInWithPassword emits SIGNED_IN the moment credentials check out — i.e.
     while the account is authenticated but not yet known to be AUTHORIZED. The
     listener below would show the dashboard right then, so a non-admin would see
     it flash up before the probe signed them out. This holds the listener off
     until showLogin() has decided. */
  let signInProbeInProgress = false;

  /* Module-scope HTML escaper. startDashboard() has its own esc(), but it is
     nested in that function and unreachable from the login/reset markup
     builders. Needed because the reset view interpolates a user-typed address
     into a value="" attribute - unescaped, a quote in that string would break
     out of the attribute and inject markup. */
  function escHtml(v) {
    return String(v ?? "")
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  /* ── What was on screen last time ─────────────────────────────────────────────
     Every screen paints its last answer at once, then the server's, and touches the
     page only when the two differ. It is kept in this browser per signed-in address
     and wiped on logout or when the server refuses the session. */
  const CACHE = "pear_admin_cache:", CACHE_MS = 7 * 86_400_000;
  const cacheKeys = () => { try { return Object.keys(localStorage).filter((k) => k.startsWith(CACHE)); } catch { return []; } };
  function cacheClear(keep) {
    cacheKeys().forEach((k) => { if (!keep || !k.startsWith(keep)) localStorage.removeItem(k); });
  }
  function cacheGet(key) {
    try { const c = JSON.parse(localStorage.getItem(CACHE + key)); return c && Date.now() - c.t < CACHE_MS ? c.v : null; } catch { return null; }
  }
  function cachePut(key, v) {
    try { localStorage.setItem(CACHE + key, JSON.stringify({ t: Date.now(), v })); } catch { /* full or private mode: the screen just loads from the server */ }
  }

  const skeleton = {
    num: `<i class="sk sk-num"></i>`,
    rows: (cols, n) => Array.from({ length: n }, () => `<tr class="sk-row" aria-hidden="true">${`<td><i class="sk sk-line"></i></td>`.repeat(cols)}</tr>`).join(""),
    blocks: (n, cls = "sk-item") => `<i class="sk ${cls}" aria-hidden="true"></i>`.repeat(n),
  };

  /* Strong-password policy: length + at least one letter and one digit. Enforced
     here for immediate feedback, and again by Supabase (Dashboard → Authentication
     → Policies → Password Requirements) which is the copy that cannot be edited
     away in devtools. updateUser() is a direct client→Supabase call, so there is
     no server hop of ours to enforce it in — set the dashboard policy to match. */
  function passwordProblem(pw, confirmPw) {
    if (pw.length < PASSWORD_MIN_LENGTH) return `הסיסמה חייבת להכיל לפחות ${PASSWORD_MIN_LENGTH} תווים`;
    if (!/[A-Za-z]/.test(pw))            return "הסיסמה חייבת להכיל לפחות אות אחת";
    if (!/[0-9]/.test(pw))               return "הסיסמה חייבת להכיל לפחות ספרה אחת";
    if (pw !== confirmPw)                return "הסיסמאות אינן תואמות";
    return null;
  }

  /* ── Login view markup - email + password, direct sign-in ───────────────────
     One card, one round-trip: signInWithPassword() against Supabase Auth returns
     a session immediately. No emailed link to wait for, so there is no "check
     your inbox" state - the form either fails with a message or the dashboard
     replaces it. */
  function loginMarkup() {
    return `
    <div id="loginView" class="login-view">
      <div class="login-card">
        <img class="login-logo" src="pear-logo.png" alt="" width="36" height="52">
        <div class="login-brand">PEAR</div>
        <p class="login-subtitle">Admin Dashboard</p>

        <form id="emailForm" autocomplete="on" novalidate>
          <div class="login-field">
            <label for="loginEmail">אימייל</label>
            <input id="loginEmail" type="email" autocomplete="email" required placeholder="admin@example.com" dir="ltr">
          </div>
          <div class="login-field">
            <label for="loginPassword">סיסמה</label>
            <input id="loginPassword" type="password" autocomplete="current-password" required placeholder="••••••••" dir="ltr">
          </div>
          <p id="emailError" class="login-error" hidden></p>
          <button type="submit" id="loginSubmitBtn" class="dash-btn login-submit">כניסה</button>
          <button type="button" id="forgotPasswordBtn" class="login-back">כניסה ראשונה או שכחת סיסמה</button>
        </form>
      </div>
    </div>`;
  }

  /* ── Dashboard shell markup ─────────────────────────────────────────────── */
  function shellMarkup() {
    return `
    <div class="app-shell">
    <aside class="sidebar" id="sidebar" aria-label="ניווט">
      <div class="sidebar__brand">
        <img src="pear-logo.png" alt="" width="26" height="37">
        <span>PEAR</span>
      </div>
      <p class="sidebar__section">חדרים</p>
      <nav class="sidebar__nav">
        <button type="button" class="nav-item" data-view="home" hidden>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 11l8-7 8 7v8.5a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 19.5zM9.5 21v-6h5v6"/></svg>
          <span><b><em>דף ה</em>בית</b><small>Home</small></span>
        </button>
        <button type="button" class="nav-item" data-view="tasks" hidden>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6.5l1.8 1.8L9 5M4 16.5l1.8 1.8L9 15M13 7h7M13 17h7"/></svg>
          <span><b>משימות</b><small>Tasks</small></span>
        </button>
        <button type="button" class="nav-item is-active" data-view="overview" aria-current="page">
          <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="7.5" height="7.5" rx="2"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="2"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="2"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="2"/></svg>
          <span><b>סקירה</b><small>Overview</small></span>
        </button>
        <button type="button" class="nav-item" data-view="analytics">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></svg>
          <span><b>גרפים<em> ואנליטיקה</em></b><small>Analytics</small></span>
        </button>
        <!-- Each is shown once whoami says the person has it; the server refuses the rest. -->
        <button type="button" class="nav-item" data-view="brands" hidden>
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="8" cy="15" r="4.5"/><path d="M11.5 11.5L20 3M16 7l3 3"/></svg>
          <span><b>מותגים<em> ומפתחות</em></b><small>Brands</small></span>
        </button>
        <button type="button" class="nav-item" data-view="outreach" hidden>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 3L10.5 13.5M21 3l-6.5 18-4-7.5L3 9.5 21 3z"/></svg>
          <span><b>אאוטריץ׳</b><small>Outreach</small></span>
        </button>
        <button type="button" class="nav-item" data-view="meetings" hidden>
          <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M8 3v4M16 3v4M3 10.5h18M9 15.5l2 2 4-4"/></svg>
          <span><b>פגישות</b><small>Meetings</small></span>
        </button>
        <button type="button" class="nav-item nav-item--people" data-view="people" hidden>
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8.5" r="3.5"/><path d="M2.5 20c.6-3.6 3.2-5.5 6.5-5.5s5.9 1.9 6.5 5.5M16 5.2a3.5 3.5 0 0 1 0 6.6M18 14.8c2 .7 3.2 2.4 3.5 5.2"/></svg>
          <span><b>אנשים</b><small>People</small></span>
        </button>
        <button type="button" class="nav-item" data-view="profile" hidden>
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 20.5c.8-4 4-6 8-6s7.2 2 8 6"/></svg>
          <span><b><em>העמוד </em>שלי</b><small>My page</small></span>
        </button>
      </nav>
      <p class="sidebar__foot">Admin Dashboard</p>
    </aside>
    <main id="dashboardView" class="dashboard-view">

      <header class="dash-top">
        <div class="dash-top__brand">
          <img class="dash-top__logo" src="pear-logo.png" alt="" width="21" height="30">
          <span class="dash-top__mark">PEAR</span>
          <span class="dash-top__sub">Session Analytics</span>
        </div>
        <h1 class="dash-top__title" id="viewTitle">סקירה</h1>
        <div class="dash-top__actions" id="topMenu">
          <!-- Super-admins only. Stays hidden until GET /api/admin/whoami confirms
               the session has no store scope; a merchant never sees it, and the
               server ignores the parameter it sets regardless. -->
          <label id="storeFilterWrap" class="store-filter" hidden>
            <span class="store-filter__label">חנות</span>
            <select id="storeFilter" class="store-filter__select" aria-label="סינון לפי חנות">
              <option value="">כל החנויות</option>
            </select>
          </label>
          <button id="peopleBtn" class="dash-btn" type="button" data-super hidden>אנשים</button>
          <button id="clearBtn"   class="dash-btn" type="button" data-super hidden>מחיקת נתונים</button>
          <button id="securityBtn" class="dash-btn" type="button">אבטחה</button>
          <button id="logoutBtn"  class="dash-btn" type="button">יציאה</button>
        </div>
        <button id="refreshBtn" class="dash-btn" type="button">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 6.2M20 4v7h-7"/></svg><span>רענון</span>
        </button>
        <button id="menuBtn" class="dash-btn" type="button" aria-label="אפשרויות" aria-expanded="false" aria-controls="topMenu">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/></svg>
        </button>
      </header>

      <div id="viewHome" dir="rtl" class="view" hidden></div>
      <div id="viewTasks" dir="rtl" class="view" hidden></div>
      <div id="viewOverview" dir="rtl" class="view">
      <section class="card">
        <h2 class="card__title">מבט כללי</h2>
        <div class="stat-row">
          <div class="stat-card">
            <span class="stat-card__num" id="statTotal">${skeleton.num}</span>
            <span class="stat-card__label">מדידות</span>
          </div>
          <div class="stat-card">
            <span class="stat-card__num" id="statVisitors">${skeleton.num}</span>
            <span class="stat-card__label">מבקרים ייחודיים</span>
          </div>
          <div class="stat-card">
            <span class="stat-card__num" id="statGarments">${skeleton.num}</span>
            <span class="stat-card__label">בגדים שנמדדו</span>
          </div>
        </div>
      </section>

      <section data-panel="users" class="card">
        <h2 class="card__title">משתמשים</h2>
        <div class="table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th>שם</th>
                <th class="col-mail">אימייל</th>
                <th>מדידות</th>
                <th>הצטרפות</th>
              </tr>
            </thead>
            <tbody id="usersRows"></tbody>
          </table>
        </div>
        <p id="usersEmpty" class="empty" hidden>עדיין אין משתמשים רשומים.</p>
        <button id="btnShowAllUsers" class="dash-btn full-page-trigger" type="button">הצג את כל המשתמשים</button>
      </section>

      <div class="two-col">
      <section data-panel="sessions" class="card">
        <h2 class="card__title">הבגדים הנמדדים ביותר</h2>
        <div id="garmentsList" class="rank-list"></div>
        <p id="garmentsEmpty" class="empty" hidden>עדיין אין נתוני בגדים.</p>
        <button id="btnShowAllGarments" class="dash-btn full-page-trigger" type="button">הצג הכל</button>
      </section>

      <section data-panel="sessions" class="card">
        <h2 class="card__title">המידות המבוקשות ביותר</h2>
        <div id="sizesList" class="rank-list"></div>
        <p id="sizesEmpty" class="empty" hidden>עדיין אין נתוני מידות.</p>
        <button id="btnShowAllSizes" class="dash-btn full-page-trigger" type="button">הצג הכל</button>
      </section>
      </div>

      <!-- Size hesitation (2026-11-25): GET /api/admin/size-hesitation, from the
           room's size switches and cart adds (room_events). -->
      <section data-panel="hes" class="card" dir="rtl">
        <h2 class="card__title">התלבטות בין מידות</h2>
        <div class="stat-row stat-row--four">
          <div class="stat-card">
            <span class="stat-card__num" id="hesTotal">${skeleton.num}</span>
            <span class="stat-card__label">לקוחות שהתלבטו</span>
          </div>
          <div class="stat-card">
            <span class="stat-card__num" id="hesAvgSizes">${skeleton.num}</span>
            <span class="stat-card__label">ממוצע מידות שנבדקו</span>
          </div>
          <div class="stat-card">
            <span class="stat-card__num" id="hesCart">${skeleton.num}</span>
            <span class="stat-card__label">הוסיפו לסל בסוף</span>
          </div>
          <div class="stat-card">
            <span class="stat-card__num" id="hesRec">${skeleton.num}</span>
            <span class="stat-card__label">בחרו בסוף את המידה המומלצת</span>
          </div>
        </div>
        <h3 class="card__subtitle">טווחי המידות הנפוצים</h3>
        <div id="hesRanges" class="rank-list"></div>
        <h3 class="card__subtitle">התלבטויות אחרונות</h3>
        <div class="table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th>פריט</th>
                <th>מידה מומלצת</th>
                <th>מידות שנבדקו</th>
                <th>נבחרה בסוף</th>
                <th>תאריך ושעה</th>
              </tr>
            </thead>
            <tbody id="hesRows"></tbody>
          </table>
        </div>
        <p id="hesEmpty" class="empty" hidden>עדיין אין התלבטויות: אף לקוח לא החליף מידה בחדר המדידה.</p>
        <p id="hesPending" class="empty" hidden>הטבלה room_events עוד לא נוצרה במסד הנתונים (supabase_setup_v9.sql).</p>
      </section>

      <!-- Cart adds (2026-11-25): GET /api/admin/room-events?type=cart_add,cart_open,
           the room's add-to-cart button and cart icon (room_events). Refreshes by itself. -->
      <section data-panel="cart" class="card" dir="rtl">
        <h2 class="card__title">הוספות לסל מתוך הממשק</h2>
        <div class="stat-row">
          <div class="stat-card">
            <span class="stat-card__num" id="cartAdds">${skeleton.num}</span>
            <span class="stat-card__label">הוספות לסל</span>
          </div>
          <div class="stat-card">
            <span class="stat-card__num" id="cartShoppers">${skeleton.num}</span>
            <span class="stat-card__label">לקוחות שהוסיפו לסל</span>
          </div>
          <div class="stat-card">
            <span class="stat-card__num" id="cartOpens">${skeleton.num}</span>
            <span class="stat-card__label">לחיצות על אייקון הסל</span>
          </div>
        </div>
        <h3 class="card__subtitle">המוצרים שהכי הרבה הוסיפו לסל</h3>
        <div id="cartProducts" class="rank-list"></div>
        <h3 class="card__subtitle">הוספות אחרונות</h3>
        <div class="table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th>פריט</th>
                <th>מידה</th>
                <th>תאריך ושעה</th>
              </tr>
            </thead>
            <tbody id="cartRows"></tbody>
          </table>
        </div>
        <p id="cartEmpty" class="empty" hidden>עדיין אף לקוח לא הוסיף מוצר לסל מתוך חדר המדידה.</p>
        <p id="cartPending" class="empty" hidden>הטבלה room_events עוד לא נוצרה במסד הנתונים (supabase_setup_v9.sql).</p>
        <p id="cartUpdated" class="rank-item__sub"></p>
      </section>

      <section data-panel="sessions" class="card">
        <h2 class="card__title">כל המדידות</h2>
        <div class="table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th>מי מדד</th>
                <th>מידה מומלצת</th>
                <th>גובה</th>
                <th>משקל</th>
                <th>בגד</th>
                <th>תאריך ושעה</th>
              </tr>
            </thead>
            <tbody id="sessionRows"></tbody>
          </table>
        </div>
        <button id="btnShowAllSessions" class="dash-btn full-page-trigger" type="button">הצג את כל הסשנים</button>
        <p id="emptyState" class="empty" hidden>עדיין אין מדידות.</p>
        <p id="dashError"  class="error" role="alert" hidden></p>
      </section>
      </div>

      <div id="viewAnalytics" class="view" hidden dir="rtl">
        <div id="analyticsRoot" class="analytics"></div>
      </div>

      <div id="viewBrands" class="view" hidden dir="rtl">
        <div id="brandSummary" class="brand-summary" hidden></div>
        <p id="brandsState" class="empty" role="status" hidden></p>
        <div id="brandsRoot">${skeleton.blocks(3, "sk-key")}</div>
      </div>

      <div id="viewOutreach" class="view" hidden dir="rtl"></div>
      <div id="viewMeetings" class="view" hidden dir="rtl"></div>
      <div id="viewPeople" class="view" hidden dir="rtl"></div>
      <div id="viewProfile" class="view" hidden dir="rtl"></div>

    </main>
    </div>

    <div id="fullPageView" class="full-page-view" hidden>
      <div class="full-page-header">
        <button id="btnBackToDashboard" class="dash-btn" type="button">חזרה לדשבורד</button>
        <h2 id="fullPageTitle" class="full-page-title"></h2>
      </div>
      <div id="fullPageContent" class="full-page-content"></div>
    </div>

    <!-- Outside the shell, which goes inert while one of these is open. -->
    <div class="sheet-back" id="sheetBack"></div>
    <section class="sheet sheet--detail" id="detailSheet" role="dialog" aria-modal="true" dir="rtl" tabindex="-1" inert></section>
    <section class="sheet sheet--ask" id="keyAskSheet" role="dialog" aria-modal="true" dir="rtl" tabindex="-1" inert></section>
    <section class="sheet sheet--ask" id="pushSheet" role="dialog" aria-modal="true" dir="rtl" tabindex="-1" inert></section>
    <section class="sheet sheet--ask" id="widgetSheet" role="dialog" aria-modal="true" dir="rtl" tabindex="-1" inert></section>
    <section class="sheet sheet--detail" id="securitySheet" role="dialog" aria-modal="true" dir="rtl" tabindex="-1" inert></section>
    <section class="sheet sheet--detail" id="taskSheet" role="dialog" aria-modal="true" dir="rtl" tabindex="-1" inert></section>
    <section class="sheet sheet--create" id="createSheet" role="dialog" aria-label="יצירה" dir="rtl" tabindex="-1" inert>
      <div class="sheet__scroll">
        <div id="createMeeting" hidden></div>
        <div id="createTask" hidden></div>
        <div id="createPerson" hidden></div>
        <div id="createBrand" hidden>
          <h2 class="card__title">מותג חדש</h2>
          <form id="brandCreate" class="brand-form" novalidate>
            <label class="brand-field"><span>שם המותג</span><input name="name" maxlength="80" autocomplete="off"></label>
            <label class="brand-field"><span>דומיינים מורשים, אחד בכל שורה</span><textarea name="domains" rows="2" dir="ltr" placeholder="fox.co.il"></textarea></label>
            <label class="brand-field"><span>מגבלת מדידות לחודש (ריק = ללא)</span><input name="limit" inputmode="numeric" dir="ltr"></label>
            <label class="brand-field"><span>שם החנות בדשבורד (ריק = שם המותג)</span><input name="store_name" maxlength="80" autocomplete="off"></label>
            <button class="dash-btn is-primary" type="submit">יצירת מותג ומפתח</button>
            <p class="brand-msg" role="status"></p>
          </form>
        </div>
      </div>
    </section>
    <button type="button" class="fab" id="fab" hidden aria-expanded="false" aria-controls="createSheet"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></button>`;
  }

  /* ── Show login form - email + password against Supabase Auth ───────────────
     signInWithPassword() proves WHO the user is and hands back a session. That
     is authentication only: any Supabase Auth user in the project can pass it,
     because sign-in talks straight to Supabase using the public anon key and
     never touches our server. Authorization is the separate step below —
     GET /api/admin/whoami runs the same ADMIN_EMAILS allowlist that guards every
     data route, and a non-admin is signed straight back out.

     Replaces the previous two-stage flow (ADMIN_PASSWORDS check, then a magic
     link). The password now lives hashed in Supabase Auth instead of in an env
     var, which is also what makes the forgot-password flow meaningful — before,
     a completed reset changed a credential this form never consulted. */
  function showLogin() {
    shownFor = null;
    dashboardNo += 1;
    checkedUntil("", null);
    cacheClear();
    document.getElementById("app").innerHTML = loginMarkup();

    const emailForm     = document.getElementById("emailForm");
    const emailInput    = document.getElementById("loginEmail");
    const passwordInput = document.getElementById("loginPassword");
    const emailError    = document.getElementById("emailError");
    const submitBtn     = document.getElementById("loginSubmitBtn");

    function setBusy(busy) {
      submitBtn.disabled = busy;
      submitBtn.textContent = busy ? "..." : "כניסה";
    }
    function showError(msg) {
      // Every failure path lands here, so releasing the listener guard here too
      // means no early return can leave it stuck on.
      signInProbeInProgress = false;
      emailError.textContent = msg;
      emailError.hidden = false;
      setBusy(false);
    }

    /* Single place that builds the authorized request, so the header can never
       drift between the first attempt and the post-refresh retry. cache: "no-store"
       because an authorization answer must never be served from a cached response
       belonging to a previous session. */
    function probeWhoami(tk) {
      return fetch("/api/admin/whoami", {
        method: "GET",
        cache: "no-store",
        headers: { Authorization: `Bearer ${tk}` },
      });
    }

    emailForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      emailError.hidden = true;
      setBusy(true);

      // Email: trim AND lowercase. Supabase stores addresses lowercased, and a
      // stray space from autofill or a mobile keyboard is the single most common
      // way a correct credential gets rejected.
      const email    = emailInput.value.trim().toLowerCase();
      const password = passwordInput.value;
      if (!email || !password) return showError("יש להזין אימייל וסיסמה");

      // Password is sent EXACTLY as typed - deliberately not trimmed. A password
      // may legitimately start or end with a space, and silently rewriting it
      // would turn a correct credential into a wrong one (and would not match
      // what Supabase stored when it was set). Surfaced in the console instead,
      // because invisible whitespace is impossible to spot in a password field.
      if (password !== password.trim()) {
        console.warn(
          "[auth] password field has leading/trailing whitespace. It is being sent " +
          "exactly as typed. If sign-in fails, check for a stray space from autofill."
        );
      }

      signInProbeInProgress = true;

      // signInWithPassword rejects (rather than returning an error) on a network
      // failure or a bad SUPABASE_URL. Unguarded, that would escape this async
      // listener and leave signInProbeInProgress stuck on, which soft-locks the
      // page: onAuthStateChange would then refuse to open the dashboard for the
      // rest of the session, with no visible reason.
      let data, error;
      try {
        ({ data, error } = await adminSupabase.auth.signInWithPassword({ email, password }));
      } catch (err) {
        console.error("[auth] signInWithPassword threw before returning a result", {
          name: err?.name, message: err?.message, supabaseUrl: SUPABASE_URL,
        });
        showError("לא ניתן להתחבר לשרת האימות. בדוק את החיבור לרשת.");
        return;
      }

      if (error) {
        // Full detail to the console. This is a client-side auth failure - it
        // carries no session material - and without the code the common causes
        // are indistinguishable from each other.
        console.error("[auth] signInWithPassword failed", {
          name:       error?.name,
          httpStatus: error?.status,     // 400 for a rejected credential
          code:       error?.code,       // e.g. "invalid_credentials"
          message:    error?.message,
          emailSent:  email,             // exactly what was transmitted
          passwordLength: password.length,   // never the value itself
        });

        const code = error?.code || "";
        if (code === "email_not_confirmed") {
          showError("החשבון לא אומת. יש לאשר את כתובת האימייל לפני התחברות.");
        } else if (error?.status === 429 || code === "over_request_rate_limit") {
          showError("יותר מדי ניסיונות התחברות. נסה שוב בעוד מספר דקות.");
        } else if (code === "invalid_credentials") {
          // Supabase returns this ONE code for three different situations: no
          // such user, wrong password, and "user exists but has no password set"
          // — which is the state of any account that only ever used magic links.
          // Not distinguished in the UI (that would confirm which addresses have
          // accounts); the console line above is where they are told apart.
          console.info(
            "[auth] invalid_credentials covers: no such user / wrong password / " +
            "account has no password set. An account created via magic link has " +
            "none until one is set in Supabase → Authentication → Users, or via " +
            "the \"שכחת סיסמה?\" reset flow."
          );
          showError("אימייל או סיסמה שגויים");
        } else {
          showError("ההתחברות נכשלה. בדוק את הקונסול לפרטים.");
        }
        return;
      }

      // Read the token back out of the STORED session rather than trusting the
      // sign-in response alone: getSession() reflects what supabase-js actually
      // persisted, so the probe below can never run against a token the client
      // failed to save (which would authorize the page while every later
      // authedFetch quietly 401s).
      let stored = null;
      try {
        ({ data: stored } = await adminSupabase.auth.getSession());
      } catch (err) {
        // Non-fatal: fall back to the token the sign-in call already returned.
        console.warn("[auth] getSession() failed, using the sign-in response token:", err?.message || err);
      }
      // let, not const: the 401 retry below may replace this with a refreshed token.
      let token = stored?.session?.access_token || data?.session?.access_token;
      if (!token) {
        console.error("[auth] sign-in reported success but no session was stored", {
          hadResponseSession: Boolean(data?.session),
          hadStoredSession:   Boolean(stored?.session),
        });
        showError("ההתחברות נכשלה, נסה שוב");
        return;
      }

      // Authorization gate. Authenticated ≠ authorized: without this a valid
      // non-admin account would land on the dashboard shell and only discover it
      // is unwelcome when every panel failed to load.
      let info = null;
      try {
        let resp = await probeWhoami(token);

        // A 401 here means the server would not accept a token Supabase had just
        // issued. The one benign explanation is a stale/expired access token, so
        // force a refresh and try once more before giving up. Anything else (a
        // project mismatch, a bad service-role key) will fail again identically,
        // and the server log names which.
        if (resp.status === 401) {
          console.warn("[auth] whoami returned 401 — refreshing the session and retrying once.");
          const { data: refreshed, error: refreshError } = await adminSupabase.auth.refreshSession();
          if (refreshError) {
            console.error("[auth] refreshSession failed", {
              name: refreshError?.name, status: refreshError?.status,
              code: refreshError?.code, message: refreshError?.message,
            });
          }
          const newToken = refreshed?.session?.access_token;
          if (newToken && newToken !== token) {
            resp = await probeWhoami(newToken);
            if (resp.ok) token = newToken;   // carry the fresh token into the dashboard
          }
        }

        const refused = resp.ok ? null : await resp.clone().json().catch(() => null);
        if (refused?.error === "second_factor") {
          // The password is right and the account is an admin's. showDashboard asks for the passkey.
          signInProbeInProgress = false;
          showDashboard(token, email);
          return;
        }
        if (!resp.ok) {
          const body = await resp.json().catch(() => ({}));
          console.error("[auth] authorization probe rejected", {
            httpStatus: resp.status,
            error:      body?.error,
            message:    body?.message,
            reason:     body?.reason,
          });
          await adminSupabase.auth.signOut();
          if (resp.status === 401) {
            // Survived a refresh, so this is not an expiry problem. The usual
            // cause is the browser and the server pointing at different Supabase
            // projects - the server log says so explicitly.
            console.error(
              "[auth] still 401 after refreshing. The server rejected a token Supabase just " +
              "issued, so this is almost certainly a project mismatch: admin.js uses " +
              `SUPABASE_URL "${SUPABASE_URL}", and the server's SUPABASE_URL / ` +
              "SUPABASE_SERVICE_ROLE_KEY must name that SAME project. Check the server log " +
              "for the [admin-auth] PROJECT MISMATCH line."
            );
            showError("האימות מול השרת נכשל. בדוק את הגדרות השרת.");
            return;
          }
          if (resp.status === 503) {
            // Server-side config fault, not a credential one - ADMIN_EMAILS is
            // unset (allowlist unconfigured) or Supabase env vars are missing.
            // Say so, or this reads as a rejected password.
            console.error(
              "[auth] 503 here means the SERVER is misconfigured, not your password. " +
              "Set ADMIN_EMAILS (and SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY) in the " +
              "deployment environment."
            );
            showError("גישת מנהל אינה מוגדרת בשרת. פנה למנהל המערכת.");
          } else if (resp.status === 403) {
            console.error(
              `[auth] signed in as "${email}", but that address is not in ADMIN_EMAILS ` +
              "on the server. Authentication succeeded; authorization did not."
            );
            showError("חשבון זה אינו מורשה לגשת ללוח הבקרה");
          } else {
            showError("שגיאת הרשאה, נסה שוב");
          }
          return;
        }
        info = await resp.json().catch(() => null);
      } catch (err) {
        console.error("[auth] authorization probe could not reach the server:", err?.message || err);
        await adminSupabase.auth.signOut();
        showError("שגיאת התחברות, נסה שוב");
        return;
      }

      // Authorized. Release the guard and open the dashboard directly rather
      // than waiting for another SIGNED_IN that will not come.
      signInProbeInProgress = false;
      setBusy(false);
      cachePut(`${email}:role`, roleOf(info));   // the tabs are drawn with the first paint
      showDashboard(token, email);
    });

    document.getElementById("forgotPasswordBtn")
      .addEventListener("click", () => showReset(emailInput.value.trim()));
  }

  /* ── Reset-password view markup - three steps in one card ────────────────────
     Steps are sections in a single card, toggled with [hidden], so the flow never
     loses the card chrome between stages. Step order: email → emailed code →
     new password twice. */
  function resetMarkup(prefillEmail) {
    return `
    <div id="resetView" class="login-view">
      <div class="login-card">
        <img class="login-logo" src="pear-logo.png" alt="" width="36" height="52">
        <div class="login-brand">PEAR</div>
        <p class="login-subtitle">בחירת סיסמה</p>

        <form id="resetForm" autocomplete="off" novalidate>

          <section id="resetStepEmail">
            <div class="login-field">
              <label for="resetEmail">אימייל</label>
              <input id="resetEmail" type="email" autocomplete="username" required
                     placeholder="admin@example.com" dir="ltr" value="${escHtml(prefillEmail)}">
            </div>
            <button type="submit" id="resetSubmitBtn" class="dash-btn login-submit">שליחת קוד</button>
          </section>

          <section id="resetStepCode" hidden>
            <p class="login-hint">אם הכתובת מורשית, נשלח אליה קוד בן 6 ספרות.</p>
            <div class="login-field">
              <label for="resetCode">קוד איפוס</label>
              <input id="resetCode" type="text" inputmode="numeric" autocomplete="one-time-code"
                     maxlength="10" placeholder="123456" dir="ltr">
            </div>
            <button type="submit" id="resetVerifyBtn" class="dash-btn login-submit">אמת קוד</button>
            <p id="resetCountdown" class="login-countdown" hidden></p>
            <button type="button" id="resetResendBtn" class="login-back" hidden>שלח קוד חדש</button>
          </section>

          <section id="resetStepPassword" hidden>
            <p class="login-hint">בחר סיסמה חדשה - לפחות ${PASSWORD_MIN_LENGTH} תווים, אותיות וספרות.</p>
            <div class="login-field">
              <label for="resetNewPassword">סיסמה חדשה</label>
              <input id="resetNewPassword" type="password" autocomplete="new-password"
                     placeholder="••••••••" dir="ltr">
            </div>
            <div class="login-field">
              <label for="resetConfirmPassword">אימות סיסמה</label>
              <input id="resetConfirmPassword" type="password" autocomplete="new-password"
                     placeholder="••••••••" dir="ltr">
            </div>
            <button type="submit" id="resetSaveBtn" class="dash-btn login-submit">עדכן סיסמה</button>
          </section>

          <p id="resetError"   class="login-error" hidden></p>
          <p id="resetSuccess" class="login-hint"  hidden>הסיסמה עודכנה. מעביר אותך למסך ההתחברות...</p>
          <button type="button" id="resetBackBtn" class="login-back">חזרה להתחברות</button>
        </form>
      </div>
    </div>`;
  }

  /* ── Reset-password flow ─────────────────────────────────────────────────────
     Every step is a call to our own server; the browser never talks to Resend and
     never holds a recovery session.
     1. email    → POST /api/auth/request-reset    server checks the allowlist,
                   then mails a 6-digit code (403 if the address is not on it)
     2. code     → POST /api/auth/verify-otp       consumes the code, returns a
                   single-use ticket
     3. password → POST /api/auth/reset-password   spends the ticket and writes
                   the password via the Supabase admin API, then back to login. */
  function showReset(prefillEmail) {
    document.getElementById("app").innerHTML = resetMarkup(prefillEmail);
    recoveryInProgress = true;

    const $ = (id) => document.getElementById(id);
    const form        = $("resetForm");
    const stepEmail   = $("resetStepEmail");
    const stepCode    = $("resetStepCode");
    const stepPass    = $("resetStepPassword");
    const errorMsg    = $("resetError");
    const successMsg  = $("resetSuccess");
    const countdownEl = $("resetCountdown");
    const resendBtn   = $("resetResendBtn");

    let step = "email";
    let email = prefillEmail || "";
    let countdownTimer = null;
    /* Issued by /api/auth/verify-otp once the code checks out, and the only
       thing that authorises step 3. Held in a closure, never in localStorage or
       a cookie - it should not outlive this view. */
    let resetTicket = "";

    function showError(msg) {
      successMsg.hidden = true;
      errorMsg.textContent = msg;
      errorMsg.hidden = false;
    }
    function clearError() { errorMsg.hidden = true; }

    function setBusy(btn, busy, label) {
      btn.disabled = busy;
      btn.textContent = busy ? "..." : label;
    }

    /* 60s resend cooldown. Mirrors the per-address cooldown the server enforces -
       this one only keeps the button honest, the server's is the real brake. */
    function startCooldown(seconds) {
      clearInterval(countdownTimer);
      let left = seconds;
      resendBtn.hidden = true;
      countdownEl.hidden = false;
      countdownEl.textContent = `ניתן לשלוח קוד חדש בעוד ${left} שניות`;
      countdownTimer = setInterval(() => {
        left -= 1;
        if (left <= 0) {
          clearInterval(countdownTimer);
          countdownEl.hidden = true;
          resendBtn.hidden = false;
          return;
        }
        countdownEl.textContent = `ניתן לשלוח קוד חדש בעוד ${left} שניות`;
      }, 1000);
    }

    /* POST helper. Returns { status, body } and never throws on a non-2xx, so
       each step can surface the server's own message rather than a generic one. */
    async function postJson(url, payload) {
      const resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = await resp.json().catch(() => ({}));
      return { status: resp.status, body };
    }

    async function requestCode(addr) {
      const { status, body } = await postJson("/api/auth/request-reset", { email: addr });
      if (status === 200 && body.ok) {
        return { ok: true, cooldownSeconds: body.cooldownSeconds || RESET_COOLDOWN_SECONDS };
      }
      return {
        ok: false,
        message: body.message || "שגיאה בשליחת הקוד, נסה שוב",
        cooldownSeconds: body.retryAfter,
      };
    }

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      clearError();

      /* Step 1 - ask the server to send a code. */
      if (step === "email") {
        const btn = $("resetSubmitBtn");
        const addr = $("resetEmail").value.trim();
        if (!addr) return showError("יש להזין כתובת אימייל");
        setBusy(btn, true, "שליחת קוד");
        try {
          const result = await requestCode(addr);
          if (!result.ok) {
            // Blocked (not allowlisted), cooling down, or the send failed. Stay
            // on this step so the address can be corrected.
            showError(result.message);
            if (result.cooldownSeconds) startCooldown(result.cooldownSeconds);
            return;
          }
          email = addr;
          step = "code";
          stepEmail.hidden = true;
          stepCode.hidden = false;
          startCooldown(result.cooldownSeconds);
          $("resetCode").focus();
        } catch (err) {
          console.warn("[reset] request failed:", err?.message || err);
          showError("שגיאה בשליחת הקוד, נסה שוב");
        } finally {
          setBusy(btn, false, "שליחת קוד");
        }
        return;
      }

      /* Step 2 - verify the emailed code. Establishes a recovery session. */
      if (step === "code") {
        const btn = $("resetVerifyBtn");
        const token = $("resetCode").value.trim();
        if (!token) return showError("יש להזין את הקוד שנשלח");
        setBusy(btn, true, "אמת קוד");
        const { status, body } = await postJson("/api/auth/verify-otp", { email, code: token });
        setBusy(btn, false, "אמת קוד");
        if (status !== 200 || !body.ok) {
          console.warn("[reset] verify rejected:", status, body?.error || "");
          // attemptsLeft is only present on a wrong-code response; the server
          // omits it once the code has been burned.
          const extra = typeof body?.attemptsLeft === "number"
            ? ` (${body.attemptsLeft} ניסיונות נותרו)` : "";
          showError((body?.message || "הקוד שגוי או פג תוקפו") + extra);
          return;
        }
        // Server consumed the code and issued a single-use ticket. Everything
        // after this point authenticates with the ticket, never the code.
        resetTicket = body.ticket;
        step = "password";
        stepCode.hidden = true;
        stepPass.hidden = false;
        clearInterval(countdownTimer);
        $("resetNewPassword").focus();
        return;
      }

      /* Step 3 - set the new password, then drop the recovery session. */
      if (step === "password") {
        const btn = $("resetSaveBtn");
        const pw      = $("resetNewPassword").value;
        const confirm = $("resetConfirmPassword").value;
        const problem = passwordProblem(pw, confirm);
        if (problem) return showError(problem);

        setBusy(btn, true, "עדכן סיסמה");
        const { status, body } = await postJson("/api/auth/reset-password", {
          email, ticket: resetTicket, password: pw,
        });
        if (status !== 200 || !body.ok) {
          console.warn("[reset] update rejected:", status, body?.error || "");
          setBusy(btn, false, "עדכן סיסמה");
          showError(body?.message || "עדכון הסיסמה נכשל, נסה שוב");
          return;
        }

        // Recovery session is single-purpose: retire it immediately so a shared
        // or unattended machine is not left holding a live admin session.
        clearError();
        successMsg.hidden = false;
        await adminSupabase.auth.signOut();
        cleanup();
        setTimeout(() => { showLogin(); }, 1500);
      }
    });

    /* Resend - only reachable once the countdown has elapsed. */
    resendBtn.addEventListener("click", async () => {
      clearError();
      resendBtn.disabled = true;
      try {
        const result = await requestCode(email);
        if (!result.ok) {
          showError(result.message);
          if (result.cooldownSeconds) startCooldown(result.cooldownSeconds);
          return;
        }
        startCooldown(result.cooldownSeconds);
      } catch (err) {
        console.warn("[reset] resend failed:", err?.message || err);
        showError("שגיאה בשליחת הקוד, נסה שוב");
      } finally {
        resendBtn.disabled = false;
      }
    });

    function cleanup() {
      clearInterval(countdownTimer);
      recoveryInProgress = false;
      email = "";
      // Drop the ticket on the way out. The server expires it independently, but
      // leaving it in a closure that outlives the view serves no purpose.
      resetTicket = "";
    }

    $("resetBackBtn").addEventListener("click", () => {
      // No session to tear down - this flow never mints one. Dropping the ticket
      // (in cleanup) is what matters; the server expires it regardless.
      cleanup();
      showLogin();
    });
  }

  /* ── Render dashboard and boot data-fetching logic ──────────────────────── */
  /* SIGNED_IN fires again whenever the tab regains focus, and beside getSession() on every
     load. Rebuilding the page for the person already looking at it is a flash, and it loses
     whatever they were typing. */
  let shownFor = null;
  /* store === null is the super-admin marker (server: req.storeScope). */
  /* kind: owner, team or brand. Anything the server did not say reads as the narrowest one. */
  const roleOf = (info) => ({ kind: info?.ok && ["owner", "team"].includes(info.kind) ? info.kind : "brand", access: info?.access || [], store: typeof info?.store === "string" ? info.store : "" });

  /* When this browser's last passkey check runs out. Only a hint for what to draw first:
     the server checks its own signed cookie on every request. */
  const CHECKED = "pear_admin_checked";
  function checkedUntil(email, until) {
    try {
      if (until === undefined) { const c = JSON.parse(localStorage.getItem(CHECKED)); return c?.email === email && c.until > Date.now(); }
      until ? localStorage.setItem(CHECKED, JSON.stringify({ email, until })) : localStorage.removeItem(CHECKED);
    } catch { /* private mode: the check is asked of the server on every load */ }
    return false;
  }
  const leave = async () => { await adminSupabase.auth.signOut(); showLogin(); };
  const freshToken = async (fallback) => (await adminSupabase.auth.getSession()).data.session?.access_token || fallback;

  function showDashboard(accessToken, email) {
    if (shownFor === email) return;
    if (checkedUntil(email)) openDashboard(accessToken, email); else showGate(accessToken, email);
  }
  function showGate(accessToken, email) {
    shownFor = email;
    checkedUntil(email, null);
    PearPasskey.gate({
      root: document.getElementById("app"), token: () => freshToken(accessToken), email, onLeave: leave,
      onPass(until) { if (until) checkedUntil(email, until); openDashboard(accessToken, email); },
    });
  }
  let dashboardNo = 0;
  function openDashboard(accessToken, email) {
    shownFor = email; dashboardNo += 1;
    cacheClear(CACHE + email + ":");
    document.getElementById("app").innerHTML = shellMarkup();
    startDashboard(accessToken, email);
  }

  /* ── All dashboard logic - unchanged except every fetch is authed ────────── */
  function startDashboard(accessToken, email) {
    const $ = (id) => document.getElementById(id);

    /* Analytics room state: the two payloads PearCharts draws from. */
    let lastDist = null, lastHes = null, currentView = "overview";
    let leftFirstView = false;                         // someone already picked a room by hand
    const openedOn = location.hash.replace("#", "");   // read before showView() rewrites the hash

    /* paint() draws a value only when it differs from the one on screen. */
    const painted = {};
    const cacheKey = (name) => `${email}:${name}`;
    const storeKey = (name) => cacheKey(`${selectedStore || "*"}:${name}`);
    function paint(name, v, draw) {
      const sig = JSON.stringify(v);
      if (painted[name] === sig) return;
      painted[name] = sig;
      draw(v);
    }

    /* Always re-reads session so auto-refreshed tokens are picked up. */
    async function currentToken() {
      const { data: { session } } = await adminSupabase.auth.getSession();
      return session?.access_token || accessToken;
    }

    const mine = dashboardNo;                    // this page, not a later one for the same person
    async function signedOut() {
      if (shownFor !== email || mine !== dashboardNo) return;            // several requests fail together; the login form opens once
      await adminSupabase.auth.signOut();
      showLogin();
    }

    async function authedFetch(url, opts = {}) {
      const tk = await currentToken();
      const res = await fetch(url, {
        ...opts,
        headers: { ...(opts.headers || {}), "Authorization": `Bearer ${tk}` },
      });
      if (res.status === 403 && (await res.clone().json().catch(() => null))?.error === "second_factor") {
        if (shownFor === email && mine === dashboardNo) { dashboardNo += 1; showGate(accessToken, email); }   // the day's check ran out
        return new Promise(() => {});              // this page is gone; nobody is left to hear the answer
      }
      return res;
    }

    /* ── Store filter (super-admins only) ───────────────────────────────────
       "" means All Stores. Every dashboard fetch runs through withStore(), so a
       new panel cannot silently escape the filter by building its own URL.

       The value is a CONVENIENCE, never a permission: the server derives a
       merchant's scope from their verified token and ignores this parameter
       outright, so tampering with it in devtools widens nothing. */
    const STORE_KEY = "pear_admin_store_filter";
    let selectedStore = "";      // super-admin's choice; "" = All Stores
    let merchantStore = "";      // a merchant's server-enforced store, for labelling
    let role = roleOf(null);
    const isOwner = () => role.kind === "owner", allStores = () => isOwner() || role.access.includes("analytics");

    /* Read but NOT applied yet. Applying a remembered filter before the selector
       is proven to render would leave a super-admin looking at a silently
       filtered dashboard with no visible control to clear it — so this is only
       promoted to selectedStore once the dropdown is actually on screen. */
    let rememberedStore = "";
    try { rememberedStore = localStorage.getItem(STORE_KEY) || ""; } catch { rememberedStore = ""; }

    function forgetStore() {
      try { localStorage.removeItem(STORE_KEY); } catch { /* private mode */ }
    }

    function withStore(url) {
      return selectedStore
        ? url + "&store_name=" + encodeURIComponent(selectedStore)
        : url;
    }

    /* The store the current view actually acts on: a super-admin's selection, or
       a merchant's fixed store. "" only when a super-admin is on All Stores. */
    function activeStore() {
      return allStores() ? selectedStore : merchantStore;
    }

    /* Keeps the destructive button honest about what it will actually delete —
       the server scopes the wipe to the same filter the dashboard is showing, and
       a merchant is scoped whether or not they can see a selector. */
    function syncClearButton() {
      const btn = $("clearBtn");
      if (!btn) return;
      const store = activeStore();
      btn.textContent = store ? `מחיקת נתוני ${store === "unassigned" ? "לא משויך" : store}` : "מחיקת כל הנתונים";
    }

    /* Establishes the role and, for a super-admin, fills the selector.

       This runs here rather than reusing the login flow's whoami answer because
       startDashboard has THREE entry points — a fresh sign-in, the SIGNED_IN
       auth event, and session restore on page load — and only the first of them
       ever probed whoami. Asking once here covers all three identically.

       Fails closed: without an answer no room is opened, and the page says so. */
    async function initStoreFilter() {
      const wrap = $("storeFilterWrap");
      const sel  = $("storeFilter");
      if (!wrap || !sel) return;

      try {
        const who = await authedFetch("/api/admin/whoami?_=" + Date.now(), { cache: "no-store" });
        if (who.status === 403) { await signedOut(); return; }
        if (!who.ok) return;
        const info = await who.json().catch(() => null);
        const now = roleOf(info);
        applyRole(now);
        cachePut(cacheKey("role"), now);
        if (can("profile")) setTimeout(() => push?.ask(), 1200);
        if (!allStores()) return;

        const res = await authedFetch("/api/admin/stores?_=" + Date.now(), { cache: "no-store" });
        const data = res.ok ? await res.json().catch(() => null) : null;
        if (!data) return;
        const stores = { total: typeof data.total === "number" ? data.total : null, stores: Array.isArray(data.stores) ? data.stores : [] };
        applyStores(stores);
        cachePut(cacheKey("stores"), stores);
      } catch (err) {
        console.error("[admin] initStoreFilter failed:", err);
      }
    }

    /* Applied twice on a return visit: from the last answer at once, then from the server's.
       It only decides which tabs are drawn; every one of those requests is refused to anyone else. */
    let roleKnown = false;
    function applyRole(now) {
      const first = !roleKnown; roleKnown = true; role = now;
      document.querySelectorAll("[data-super]").forEach((b) => { b.hidden = !isOwner(); });
      document.querySelectorAll(".sidebar .nav-item").forEach((b) => { b.hidden = !can(b.dataset.view); });
      document.body.classList.toggle("is-brand", role.kind === "brand");
      if (!allStores()) {
        // A merchant is pinned server-side. Remember their store for the Clear
        // label, and drop any stale filter this browser kept from a previous
        // super-admin session on the same machine.
        merchantStore = role.store;
        selectedStore = "";
        $("storeFilterWrap").hidden = true;
        forgetStore();
      }
      if (!can(currentView)) showView(firstView());
      else if (first && !leftFirstView) showView(openedOn);          // home, or a direct link, now that the role is known
      syncFab();
      syncClearButton();
    }

    function applyStores({ total, stores }) {
      const sel = $("storeFilter");
      paint("stores", { total, stores }, () => {
        sel.innerHTML =
          `<option value="">כל החנויות${total != null ? ` (${total})` : ""}</option>` +
          stores.map((s) =>
            `<option value="${esc(s.store_name)}">${esc(s.store_name === "unassigned" ? "לא משויך" : s.store_name)} (${s.count})</option>`
          ).join("");
      });
      // Promote the remembered filter only now, with the control on screen and
      // the store confirmed to still exist — a store whose rows were all
      // cleared would otherwise filter the dashboard to nothing.
      selectedStore = stores.some((s) => s.store_name === rememberedStore) ? rememberedStore : "";
      if (selectedStore !== rememberedStore) { forgetStore(); rememberedStore = ""; }
      sel.value = selectedStore;
      syncClearButton();
      $("storeFilterWrap").hidden = false;
    }

    $("storeFilter").addEventListener("change", (e) => {
      selectedStore = rememberedStore = e.target.value || "";
      try {
        if (selectedStore) localStorage.setItem(STORE_KEY, selectedStore);
        else localStorage.removeItem(STORE_KEY);
      } catch { /* private mode — the filter still works for this session */ }
      syncClearButton();
      paintCached();
      loadSessions();
    });

    /* ── Logout ─────────────────────────────────────────────────────────── */
    const logoutBtn = $("logoutBtn");
    if (logoutBtn) logoutBtn.addEventListener("click", async () => {
      logoutBtn.disabled = true;
      await push?.leave();
      await adminSupabase.auth.signOut();
      showLogin();
    });

    /* ── Full-page overlay (הצג הכל) - shows ALL items for one section ───── */
    function showFullPage(title, htmlContent) {
      const overlay = $("fullPageView");
      const titleEl = $("fullPageTitle");
      const contentEl = $("fullPageContent");
      const dash = $("dashboardView");
      if (!overlay || !titleEl || !contentEl) return;
      titleEl.textContent = title;
      contentEl.innerHTML = htmlContent;
      overlay.hidden = false;
      if (dash) dash.hidden = true;
      window.scrollTo(0, 0);
    }

    function hideFullPage() {
      const overlay = $("fullPageView");
      const dash = $("dashboardView");
      if (overlay) overlay.hidden = true;
      if (dash) dash.hidden = false;
    }

    const backBtn = $("btnBackToDashboard");
    if (backBtn) backBtn.addEventListener("click", hideFullPage);

    /* ── Refresh / clear ────────────────────────────────────────────────── */
    const refreshBtn = $("refreshBtn");
    if (refreshBtn) refreshBtn.addEventListener("click", async () => {
      refreshBtn.classList.add("is-busy"); refreshBtn.disabled = true;
      if (!roleKnown) await initStoreFilter();
      await Promise.all([loadSessions(), currentView === "brands" ? loadBrands() : rooms[currentView]?.refresh()]);
      refreshBtn.classList.remove("is-busy"); refreshBtn.disabled = false;
    });
    const menuBtn = $("menuBtn"), topMenu = $("topMenu");
    const openMenu = (on) => { topMenu.classList.toggle("is-open", on); menuBtn.setAttribute("aria-expanded", String(on)); };
    menuBtn.addEventListener("click", () => openMenu(!topMenu.classList.contains("is-open")));
    $("dashboardView").addEventListener("click", (e) => { if (!e.target.closest(".dash-top")) openMenu(false); });
    topMenu.addEventListener("click", (e) => { if (e.target.closest("button")) openMenu(false); });
    topMenu.addEventListener("change", () => openMenu(false));

    /* Scoped to whatever the dashboard is currently showing. The confirm names
       the store explicitly, so "Clear FOX" can never be read as "clear everything"
       — and the server applies the same filter, so the label cannot drift from
       what is actually deleted. */
    const clearBtn = $("clearBtn");
    if (clearBtn) clearBtn.addEventListener("click", async () => {
      const store = activeStore();
      const message = store
        ? `למחוק לצמיתות את כל המדידות של ${store}?\n\nמדידות של חנויות אחרות לא יימחקו. אי אפשר לבטל את הפעולה.`
        : "למחוק לצמיתות את כל המדידות, מכל החנויות?\n\nאי אפשר לבטל את הפעולה.";
      if (!confirm(message)) return;
      clearBtn.disabled = true;
      try {
        const res = await authedFetch(withStore("/api/sessions?_=" + Date.now()), { method: "DELETE" });
        if (!res.ok) throw new Error("Server error " + res.status);
        await loadSessions();
      } catch (err) {
        const errEl = $("dashError");
        if (errEl) { errEl.textContent = "המחיקה נכשלה: " + (err.message || err); errEl.hidden = false; }
      } finally {
        clearBtn.disabled = false;
      }
    });

    /* ── Data fetch helpers - reused by the dashboard (limited) views AND the
       "הצג הכל" full-page overlays, which always pull fresh data. ─────────── */
    async function fetchAllSessions() {
      const url = withStore("/api/sessions?_=" + Date.now());
      const res = await authedFetch(url, { cache: "no-store" });
      if (res.status === 401) { await signedOut(); throw new Error("Unauthorized"); }
      const rawText = await res.text();
      let data;
      try { data = JSON.parse(rawText); } catch { data = null; }
      console.log("[admin] GET /api/sessions →", res.status, res.ok ? "OK" : "ERROR");
      if (!res.ok || !data || data.ok === false) {
        throw new Error((data && (data.message || data.error)) || ("Server error " + res.status));
      }
      return Array.isArray(data.sessions) ? data.sessions : [];
    }

    async function fetchAllUsers() {
      const url = withStore("/api/admin/users?_=" + Date.now());
      const res = await authedFetch(url, { cache: "no-store" });
      if (res.status === 401) { await signedOut(); throw new Error("Unauthorized"); }
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || data.ok === false) {
        throw new Error((data && (data.message || data.error)) || ("Server error " + res.status));
      }
      return Array.isArray(data.users) ? data.users : [];
    }

    function usersBySessionCount(users) {
      return [...users].sort((a, b) => (b.session_count || 0) - (a.session_count || 0));
    }

    /* ── Data load + render ─────────────────────────────────────────────── */
    /* One entry per block of the overview: what it keeps, how it draws, and its loading state.
       `nums` and `lists`/`rows` name the elements a first visit fills with skeletons. */
    const PANELS = {
      sessions: { draw: (v) => { renderStats(v); renderUsageStats(v); renderRows(v); }, nums: ["statTotal", "statVisitors", "statGarments"], lists: ["garmentsList", "sizesList"], rows: { sessionRows: [6, 6] } },
      users:    { draw: renderUsers, nums: [], lists: [], rows: { usersRows: [4, 5] } },
      hes:      { draw: renderSizeHesitation, nums: ["hesTotal", "hesAvgSizes", "hesCart", "hesRec"], lists: ["hesRanges"], rows: { hesRows: [5, 3] } },
      cart:     { draw: renderCartEvents, nums: ["cartAdds", "cartShoppers", "cartOpens"], lists: ["cartProducts"], rows: { cartRows: [3, 3] } },
    };
    function setLoading(name, on) {
      const p = PANELS[name], put = (id, html) => { const el = $(id); if (el) el.innerHTML = html; };
      p.nums.forEach((id) => put(id, on ? skeleton.num : "–"));
      p.lists.forEach((id) => put(id, on ? skeleton.blocks(3) : ""));
      Object.entries(p.rows).forEach(([id, [cols, n]]) => put(id, on ? skeleton.rows(cols, n) : ""));
      document.querySelectorAll(`[data-panel="${name}"] .empty`).forEach((el) => { el.hidden = true; });
      delete painted[name];
    }

    /* The last answers for the store on screen, or skeletons where there are none. */
    let paintedStore = "";
    function paintCached() {
      paintedStore = selectedStore;
      Object.keys(PANELS).forEach((name) => {
        const v = cacheGet(storeKey(name));
        if (v) paint(name, v, PANELS[name].draw); else setLoading(name, true);
      });
      lastDist = cacheGet(storeKey("dist")); lastHes = cacheGet(storeKey("hes"));
      if (currentView === "analytics") renderAnalytics();
    }

    /* read() -> the value to keep, or null when the server had no usable answer. */
    async function refreshPanel(name, read) {
      const store = selectedStore, key = storeKey(name);
      let v = null, failure = null;
      try { v = await read(); } catch (err) { failure = err; console.error(`[admin] ${name} failed:`, err); }
      if (store !== selectedStore || shownFor !== email) return null;     // the filter moved on, or logged out
      const p = PANELS[name];
      if (v) { cachePut(key, v); if (p) paint(name, v, p.draw); }
      else if (p && !painted[name]) setLoading(name, false);
      if (failure) throw failure;
      return v;
    }

    async function loadSessions() {
      if (shownFor !== email) return;                              // signed out while the role was being asked
      if (!roleKnown) {
        const errEl = $("dashError"); errEl.textContent = "הבדיקה של ההרשאות לא הצליחה. אפשר ללחוץ על רענון."; errEl.hidden = false;
        return;
      }
      if (!can("overview")) return;
      $("dashError").hidden = true;
      await Promise.all([
        refreshPanel("sessions", async () => sessionsSummary(await fetchAllSessions())).catch((err) => {
          const errEl = $("dashError");
          if (errEl) { errEl.textContent = "טעינת הנתונים נכשלה: " + (err.message || err); errEl.hidden = false; }
        }),
        refreshPanel("users", async () => usersBySessionCount(await fetchAllUsers()).slice(0, 5)
          .map(({ name, email, session_count, created_at }) => ({ name, email, session_count, created_at }))).catch(() => {}),
        loadDistributions(),
        loadSizeHesitation(),
        loadCartEvents(),
      ]);
    }

    /* Everything the overview shows of the sessions; the full list is fetched on demand. */
    function sessionsSummary(sessions) {
      return {
        total: sessions.length,
        visitors: new Set(sessions.map((s) => s.session_id).filter(Boolean)).size,
        garments: new Set(sessions.map((s) => s.garment_name || s.garment_id).filter(Boolean)).size,
        topGarments: computeGarmentStats(sessions).slice(0, 5), topSizes: computeSizeStats(sessions).slice(0, 5),
        recent: sessions.slice(0, 10).map(({ session_id, user_name, size, height, weight, garment_name, garment_id, created_at }) =>
          ({ session_id, user_name, size, height, weight, garment_name, garment_id, created_at })),
      };
    }

    function renderStats(v) {
      const set = (id, n) => { const el = $(id); if (el) el.textContent = n; };
      set("statTotal", v.total);
      set("statVisitors", v.visitors);
      set("statGarments", v.garments);
    }

    function val(v, unit) {
      if (v === "" || v === null || v === undefined) return "";
      return esc(v) + (unit || "");
    }

    function sizeBadge(s) {
      const size = (s.size || "").trim();
      return size
        ? `<span class="size-badge">${esc(size.toUpperCase())}</span>`
        : `<span class="size-badge size-badge--none"></span>`;
    }

    function garmentCell(s) {
      const name = s.garment_name || "";
      const id   = s.garment_id ? `<span class="garment-id">${esc(s.garment_id)}</span>` : "";
      return `<span class="garment-name">${esc(name)}</span>${id}`;
    }

    function timeCell(ts) {
      if (!ts) return "";
      const d = new Date(ts);
      if (isNaN(d)) return esc(ts);
      return d.toLocaleString("he-IL", {
        year: "numeric", month: "short", day: "2-digit",
        hour: "2-digit", minute: "2-digit",
      });
    }

    function shortId(id) {
      if (!id) return "";
      return id.length > 14 ? id.slice(0, 8) + "…" + id.slice(-4) : id;
    }

    function sessionRowHTML(s) {
      return `<tr>` +
        `<td data-label="מי מדד">${s.user_name ? `<bdi>${esc(s.user_name)}</bdi>` : `<span class="cell-id" title="${esc(s.session_id)}">${esc(shortId(s.session_id))}</span>`}</td>` +
        `<td data-label="מידה מומלצת">${sizeBadge(s)}</td>` +
        `<td data-label="גובה">${val(s.height, " ס\"מ")}</td>` +
        `<td data-label="משקל">${val(s.weight, " ק\"ג")}</td>` +
        `<td data-label="בגד">${garmentCell(s)}</td>` +
        `<td data-label="תאריך ושעה" class="cell-time">${esc(timeCell(s.created_at))}</td>` +
        `</tr>`;
    }

    /* newest first, the latest 10 */
    function renderRows({ recent }) {
      $("emptyState").hidden = recent.length > 0;
      $("sessionRows").innerHTML = recent.map(sessionRowHTML).join("");
    }

    const SESSIONS_TABLE_HEAD =
      `<tr><th>מי מדד</th><th>מידה מומלצת</th><th>גובה</th><th>משקל</th><th>בגד</th><th>תאריך ושעה</th></tr>`;

    function sessionsTableHTML(sessions) {
      if (!sessions.length) return `<p class="empty">עדיין אין מדידות.</p>`;
      const rows = sessions.map(sessionRowHTML).join("");
      return `<div class="table-scroll"><table class="data-table"><thead>${SESSIONS_TABLE_HEAD}</thead><tbody>${rows}</tbody></table></div>`;
    }

    function esc(v) {
      return String(v ?? "")
        .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
    }

    function rankItemHTML(it, i, max, unit) {
      const pct = Math.max(6, Math.round((it.count / max) * 100));
      return `<div class="rank-item">` +
        `<span class="rank-item__bar" style="width:${pct}%"></span>` +
        `<span class="rank-item__main">` +
          `<span class="rank-item__rank">${i + 1}</span>` +
          `<span class="rank-item__label">${esc(it.label)}` +
            (it.sub ? ` <span class="rank-item__sub">· ${esc(it.sub)}</span>` : "") +
          `</span>` +
        `</span>` +
        `<span class="rank-item__count">${it.count} ${esc(unit)}</span>` +
        `</div>`;
    }

    function rankListHTML(items, unit) {
      if (!items.length) return "";
      const max = items[0].count || 1;
      return items.map((it, i) => rankItemHTML(it, i, max, unit)).join("");
    }

    function renderRankList(gridId, emptyId, items, unit) {
      const grid  = $(gridId);
      const empty = $(emptyId);
      if (!grid) return;
      if (!items.length) { grid.innerHTML = ""; if (empty) empty.hidden = false; return; }
      if (empty) empty.hidden = true;
      grid.innerHTML = rankListHTML(items, unit);
    }

    function computeGarmentStats(sessions) {
      const byGarment = new Map();
      for (const s of sessions) {
        const name = String(s.garment_name || "פריט לא מזוהה").trim();
        const type = String(s.garment_type || "").trim();
        const key  = type ? `${name}|${type}` : name;
        if (!byGarment.has(key)) byGarment.set(key, { label: name, sub: type, count: 0 });
        byGarment.get(key).count += 1;
      }
      return [...byGarment.values()].sort((a, b) => b.count - a.count);
    }

    function computeSizeStats(sessions) {
      const bySize = new Map();
      for (const s of sessions) {
        const size = String(s.size || "").trim().toUpperCase();
        if (!size) continue;
        bySize.set(size, (bySize.get(size) || 0) + 1);
      }
      return [...bySize.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([label, count]) => ({ label, sub: "", count }));
    }

    function renderUsageStats(v) {
      renderRankList("garmentsList", "garmentsEmpty", v.topGarments, "מדידות");
      renderRankList("sizesList", "sizesEmpty", v.topSizes, "בקשות");
    }

    function userRowHTML(u) {
      return `<tr>` +
        `<td data-label="שם">${esc(u.name || "")}</td>` +
        `<td data-label="אימייל" class="col-mail"><bdi>${esc(u.email || "")}</bdi></td>` +
        `<td data-label="מדידות"><span class="size-badge">${esc(String(u.session_count ?? 0))}</span></td>` +
        `<td data-label="הצטרפות" class="cell-time">${esc(timeCell(u.created_at))}</td>` +
        `</tr>`;
    }

    const USERS_TABLE_HEAD = `<tr><th>שם</th><th class="col-mail">אימייל</th><th>מדידות</th><th>הצטרפות</th></tr>`;

    function usersTableHTML(users) {
      if (!users.length) return `<p class="empty">עדיין אין משתמשים רשומים.</p>`;
      const rows = users.map(userRowHTML).join("");
      return `<div class="table-scroll"><table class="data-table"><thead>${USERS_TABLE_HEAD}</thead><tbody>${rows}</tbody></table></div>`;
    }

    /* top 5 users, ranked by session_count descending */
    function renderUsers(users) {
      $("usersEmpty").hidden = users.length > 0;
      $("usersRows").innerHTML = users.map(userRowHTML).join("");
    }

    /* ── Rooms (sidebar) ─────────────────────────────────────────────────────
       "overview" is the original dashboard; "analytics" is the chart room
       (admin-charts.js). The choice lives in the URL hash so a refresh or a
       shared link opens the same room. */
    const VIEWS = {
      home:      { el: "viewHome",      title: "דף הבית" },
      tasks:     { el: "viewTasks",     title: "משימות", create: "task" },
      overview:  { el: "viewOverview",  title: "סקירה" },
      analytics: { el: "viewAnalytics", title: "גרפים ואנליטיקה" },
      brands:    { el: "viewBrands",    title: "מותגים ומפתחות", create: "brand" },
      outreach:  { el: "viewOutreach",  title: "אאוטריץ׳" },
      meetings:  { el: "viewMeetings",  title: "פגישות", create: "meeting" },
      people:    { el: "viewPeople",    title: "אנשים והרשאות", create: "person" },
      profile:   { el: "viewProfile",   title: "העמוד שלי" },
    };
    /* What this person's rooms are. Only what is drawn: the server checks every request by itself. */
    const can = (view) => isOwner() || (role.kind === "brand" ? ["overview", "analytics"].includes(view)
      : ["home", "profile"].includes(view) || role.access.includes(view === "overview" ? "analytics" : view));
    const firstView = () => can("home") ? "home" : "overview";

    /* The two rooms of their own files (admin-outreach.js, admin-meetings.js). */
    async function adminApi(path, body) {
      const res = await authedFetch("/api/admin" + path, body === undefined
        ? { cache: "no-store" }
        : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (res.status === 401) await signedOut();
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || !data.ok) throw Object.assign(new Error((data && data.message) || "הפעולה נכשלה. אפשר לנסות שוב."), { data });
      return data;
    }
    const roomContext = {
      api: adminApi, esc, skeleton,
      get: (name) => cacheGet(cacheKey(name)), put: (name, v) => cachePut(cacheKey(name), v),
      isOpen: (name) => shownFor === email && mine === dashboardNo && currentView === name,
    };
    /* ── Sheets over the page: one meeting, and the "+" panel ── */
    const fab = $("fab"), back = $("sheetBack"), shell = document.querySelector(".app-shell");
    let openSheet = null;
    function makeSheet(node) {
      let from = null;
      const self = {
        body: node, beforeClose: null,
        open(label) {
          if (openSheet && openSheet !== self) openSheet.drop();
          if (openSheet !== self) from = document.activeElement;
          openSheet = self;
          if (label) node.setAttribute("aria-label", label);
          shell.inert = true; node.inert = false;
          node.classList.add("is-open"); back.classList.add("is-open");
          fab.classList.toggle("is-open", node.id === "createSheet"); fab.setAttribute("aria-expanded", String(node.id === "createSheet"));
          fab.inert = node.id !== "createSheet";
          node.focus({ preventScroll: true });
        },
        drop() {
          openSheet = null;
          node.inert = true; shell.inert = false; fab.inert = false;
          node.classList.remove("is-open"); back.classList.remove("is-open"); fab.classList.remove("is-open"); fab.setAttribute("aria-expanded", "false");
          if (from?.isConnected) from.focus({ preventScroll: true });
        },
        /* true once closed; a sheet with unsaved words may refuse */
        async close() {
          if (openSheet !== self) return true;
          if (self.beforeClose && !(await self.beforeClose())) return false;
          if (openSheet === self) self.drop();
          return true;
        },
      };
      return self;
    }
    const detailSheet = makeSheet($("detailSheet")), createSheet = makeSheet($("createSheet"));
    /* The "+" belongs to the room: it adds what that room holds, and a room that holds nothing has none. */
    const CREATE = { meeting: "createMeeting", brand: "createBrand", task: "createTask", person: "createPerson" };
    const CREATE_LABEL = { meeting: "פגישה חדשה", brand: "מותג ומפתח חדשים", task: "משימה חדשה", person: "אדם חדש" };
    function syncFab() {
      const what = can(currentView) && VIEWS[currentView].create;
      fab.hidden = !what;
      if (what) fab.setAttribute("aria-label", CREATE_LABEL[what]);
    }
    function openCreate(what) {
      Object.entries(CREATE).forEach(([k, id]) => { $(id).hidden = k !== what; });
      createSheet.open(CREATE_LABEL[what]); rooms[what === "person" ? "people" : what + "s"]?.opened?.();
    }
    fab.addEventListener("click", () => {
      if (openSheet === createSheet) return createSheet.close();
      rooms.people?.forget(); openCreate(VIEWS[currentView].create);
    });
    $("peopleBtn").addEventListener("click", () => showView("people"));
    back.addEventListener("click", () => openSheet?.close());
    document.onkeydown = (e) => { if (e.key === "Escape" && openSheet) openSheet.close(); };

    const security = PearPasskey.room({ sheet: makeSheet($("securitySheet")), token: currentToken, esc, nameOf: (e) => e.split("@")[0] });
    $("securityBtn").addEventListener("click", () => security.open());

    const tasksRoom = window.PearTasks?.($("viewTasks"), { ...roomContext, form: $("createTask"), sheet: makeSheet($("taskSheet")), closeCreate: () => createSheet.close() });
    const push = window.PearPush?.({ ...roomContext, email, sheet: makeSheet($("pushSheet")), busy: () => openSheet || document.hidden || shownFor !== email || mine !== dashboardNo });
    if ("serviceWorker" in navigator) navigator.serviceWorker.onmessage = (e) => { if (VIEWS[e.data?.open] && shownFor === email && mine === dashboardNo) { leftFirstView = true; showView(e.data.open); } };
    const profileRoom = window.PearProfile?.($("viewProfile"), { ...roomContext, push, widget: window.PearWidget?.({ ...roomContext, token: currentToken, sheet: makeSheet($("widgetSheet")) }), onName: () => { if (can("tasks")) tasksRoom?.refresh(); } });
    const rooms = {
      profile: profileRoom,
      tasks: tasksRoom,
      home: tasksRoom && window.PearHome?.($("viewHome"), { ...roomContext, tasks: tasksRoom, go(view, id) { if (id) rooms.meetings.reveal(id); showView(view); } }),
      people: window.PearPeople?.($("viewPeople"), { ...roomContext, form: $("createPerson"), compose: () => openCreate("person"), closeCreate: () => createSheet.close() }),
      outreach: window.PearOutreach?.($("viewOutreach"), roomContext),
      meetings: window.PearMeetings?.($("viewMeetings"), { ...roomContext, form: $("createMeeting"), sheet: detailSheet, go: (view) => showView(view), prefs: () => profileRoom.prefs(), compose: () => openCreate("meeting"), closeCreate: () => createSheet.close() }),
    };

    let distFailed = false;
    function renderAnalytics() {
      const root = $("analyticsRoot");
      if (!window.PearCharts || !root) return;
      if (!lastDist) {
        delete painted.analytics;
        root.innerHTML = distFailed ? `<p class="error" role="alert">טעינת הנתונים נכשלה. אפשר ללחוץ על רענון.</p>`
          : `<div class="ch-kpis">${skeleton.blocks(5, "sk-tile")}</div><div class="ch-grid">${skeleton.blocks(4, "sk-chart")}</div>`;
        return;
      }
      root.classList.toggle("is-still", !!painted.analytics);        // the bars grow once, not on every update
      paint("analytics", { dist: lastDist, hes: lastHes }, (v) => window.PearCharts.render(root, v));
    }

    function showView(name) {
      if (!VIEWS[name] || !can(name)) name = firstView();
      const same = currentView === name;
      if (!same) rooms[currentView]?.leave?.();
      currentView = name;
      Object.entries(VIEWS).forEach(([k, v]) => { const el = $(v.el); if (el) el.hidden = k !== name; });
      document.querySelectorAll(".sidebar .nav-item").forEach((b) => {
        const on = b.dataset.view === name;
        b.classList.toggle("is-active", on);
        if (on) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
      });
      if (!same) openSheet?.close();
      syncFab();
      const t = $("viewTitle"); if (t) t.textContent = VIEWS[name].title;
      try { history.replaceState(null, "", name === firstView() ? location.pathname + location.search : "#" + name); } catch {}
      if (name === "analytics") renderAnalytics();
      if (name === "brands") loadBrands();
      rooms[name]?.show();
      if (!same) window.scrollTo({ top: 0 });
    }

    document.querySelectorAll(".sidebar .nav-item").forEach((b) =>
      b.addEventListener("click", () => { leftFirstView = true; showView(b.dataset.view); }));
    window.addEventListener("hashchange", () => { if (shownFor === email) showView(location.hash.replace("#", "")); });

    /* iOS opens the home-screen app without an address, so the page that was tapped in a widget waits on the server (lib/widget.js). */
    async function tappedRoom() {
      if (document.hidden || shownFor !== email || mine !== dashboardNo) return;
      try {
        const res = await authedFetch("/api/admin/widget/opened", { method: "POST" }), room = res.ok && (await res.json()).room;
        if (room && VIEWS[room] && shownFor === email && mine === dashboardNo) { leftFirstView = true; showView(room); }
      } catch { /* the app stays on its page */ }
    }
    if (navigator.standalone === true) { document.addEventListener("visibilitychange", tappedRoom); tappedRoom(); }

    /* ── Brands: keys, domains, limits, usage (lib/brands.js on the server) ── */
    const EMBED_SRC = "https://app.pear-ai.io/widget/pear-widget.js";
    const USAGE_KINDS = [
      ["live_session", "מדידה חיה"], ["photo_tryon", "מדידה מתמונה"], ["body_estimate", "הערכת מידות"],
      ["classify_images", "סיווג תמונות"], ["garment_category", "קטגוריית בגד"], ["garment_box", "איתור בגד"],
      ["garment_fit", "גזרת בגד"], ["classify_garment", "סיווג לפי שם"],
    ];
    let brands = [];
    const brandStats = cacheGet(cacheKey("brand-stats")) || {};       // id -> the last stats answer

    /* The parsed answer, or an Error carrying the server's own sentence. */
    async function brandsApi(path, body) {
      const res = await authedFetch("/api/admin/brands" + path, body === undefined
        ? { cache: "no-store" }
        : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (res.status === 401) { await signedOut(); }
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || !data.ok) throw Object.assign(new Error((data && data.message) || "הפעולה נכשלה. אפשר לנסות שוב."), { shown: true });
      return data;
    }

    /* White or black, whichever reads on the brand's colour. */
    const onColor = (hex) => {
      const n = parseInt(String(hex).slice(1), 16);
      return 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) > 160 ? "#0D0D0D" : "#fff";
    };
    const linesOf = (text) => text.split(/[\s,]+/).filter(Boolean);
    const embedOf = (key) => `<script src="${EMBED_SRC}" data-pear-key="${key}"></` + `script>`;
    const DOTS = "•".repeat(12), hintOf = (b) => (b.key_hint || "pk_") + DOTS;
    const dayOf = (v) => v ? new Date(v).toLocaleDateString("he-IL", { day: "numeric", month: "numeric", year: "numeric", timeZone: "Asia/Jerusalem" }) : "עוד לא";

    /* Two brands on one domain: an embed without a key cannot be matched there. */
    function sharedDomains(b) {
      const covers = (a, c) => a === c || a.endsWith("." + c) || c.endsWith("." + a);
      return (b.allowed_domains || []).filter((d) =>
        brands.some((o) => o.id !== b.id && (o.allowed_domains || []).some((x) => covers(d, x))));
    }

    /* The same rule Pear tags sessions with: the set name, else the brand's name. */
    const storeOfBrand = (b) => b.store_name || b.name;

    function limitBarHTML(b) {
      if (b.monthly_limit == null) return "";
      const used = Number(b.month_tryons || 0), limit = Number(b.monthly_limit);
      const pct = limit ? Math.min(100, Math.round((used / limit) * 100)) : 100;
      const level = pct >= 100 ? " is-full" : pct >= 80 ? " is-near" : "";
      return `<div class="limit-bar${level}" role="progressbar" aria-label="ניצול המכסה החודשית" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}">
          <div class="limit-bar__track"><i style="width:${pct}%"></i></div>
          <span>${pct}% מהמכסה החודשית${pct >= 100 ? " - המכסה נגמרה" : pct >= 80 ? " - מתקרב למכסה" : ""}</span>
        </div>`;
    }

    const LOCK = `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2.5"/><path d="M8.5 11V8a3.5 3.5 0 0 1 7 0v3"/></svg>`;
    const lockedHTML = (b) => `
          <div class="key-box__line"><span>מפתח</span><button type="button" class="key-pill" data-act="reveal"><span dir="ltr">${esc(hintOf(b))}</span>${LOCK}</button></div>
          <p class="key-box__note" role="status">המפתח וקוד ההטמעה מוסתרים. לחיצה על המפתח תציג אותם, אחרי אימות עם פנים או טביעת אצבע.</p>`;
    const openedHTML = (key) => `
          <div class="key-box__line"><span>מפתח</span><code dir="ltr">${esc(key)}</code><button class="dash-btn" type="button" data-act="copy-key">העתקה</button></div>
          <div class="key-box__line"><span>קוד הטמעה לאתר</span><code dir="ltr">${esc(embedOf(key))}</code><button class="dash-btn" type="button" data-act="copy-embed">העתקה</button></div>
          <div class="key-box__foot"><i></i><p class="key-box__note" role="status">המפתח יוסתר שוב בעוד דקה.</p><button class="dash-btn" type="button" data-act="hide">הסתרה עכשיו</button></div>`;

    /* An opened key lives here only: never in the list, the cache or a row that is closed. */
    const SHOW_MS = 60_000, passkey = PearPasskey.again(currentToken);
    let shown = null;                                    // { id, key, timer }
    function hideKey() {
      if (!shown) return;
      const { id, timer } = shown; shown = null; clearTimeout(timer);
      const card = cardOf(id), b = brands.find((x) => x.id === id);
      if (card && b) { card.querySelector(".key-box").innerHTML = lockedHTML(b); card.classList.remove("is-shown"); }
    }
    /* The device is asked only after our own card has said what for, and its button was pressed. */
    const askSheet = makeSheet($("keyAskSheet"));
    function askHTML(b) {
      return `<div class="ask" data-ask>
          <div class="ask__art" aria-hidden="true"><svg viewBox="0 0 64 64"><path d="M6 18V12a6 6 0 0 1 6-6h6M46 6h6a6 6 0 0 1 6 6v6M58 46v6a6 6 0 0 1-6 6h-6M18 58h-6a6 6 0 0 1-6-6v-6"/></svg><img src="pear-logo.png" alt=""><svg class="ask__tick" viewBox="0 0 64 64"><path d="M20 33l8.5 8.5L45 24"/></svg></div>
          <h2><bdi>PEAR Admin</bdi> רוצה להשתמש בפסקי שלך</h2>
          <p>כדי לפתוח את המפתח של <b dir="auto">${esc(b.name)}</b></p>
          <p class="ask__note" role="status"></p>
          <button type="button" class="dash-btn is-primary ask__go" data-ask-go>פתיחה עם פסקי</button>
          <button type="button" class="ask__no" data-ask-no>ביטול</button></div>`;
    }
    function revealKey(card, b) {
      hideKey(); openRow(card, true);
      passkey.prepare();
      askSheet.body.innerHTML = askHTML(b); askSheet.open(`אימות לפתיחת המפתח של ${b.name}`);
      const root = askSheet.body.firstElementChild, go = root.querySelector("[data-ask-go]"), note = root.querySelector(".ask__note");
      const here = () => root.isConnected && openSheet === askSheet;      // cancelled meanwhile: the answer is dropped
      go.focus({ preventScroll: true });
      root.querySelector("[data-ask-no]").onclick = () => askSheet.close();
      go.onclick = async () => {
        go.disabled = true; note.classList.remove("is-bad"); note.textContent = "ממתין לאימות במכשיר…"; root.classList.add("is-checking");
        try {
          const { public_key: key } = await brandsApi(`/${b.id}/key`, { response: await passkey.answer() });
          if (!here()) return;
          root.classList.replace("is-checking", "is-passed"); note.textContent = "אומת";
          await new Promise((r) => setTimeout(r, matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 650));
          if (!here()) return;
          askSheet.drop();
          const row = cardOf(b.id);
          if (!row?.classList.contains("is-open") || document.hidden) return;
          shown = { id: b.id, key, timer: setTimeout(hideKey, SHOW_MS) };
          const box = row.querySelector(".key-box");
          box.innerHTML = openedHTML(key); row.classList.add("is-shown"); box.querySelector("button").focus({ preventScroll: true });
        } catch (err) {
          if (!here()) return;
          root.classList.remove("is-checking"); note.textContent = passkey.why(err); note.classList.add("is-bad");
          go.disabled = false; go.textContent = "ניסיון נוסף"; passkey.prepare();
        }
      };
    }
    document.addEventListener("visibilitychange", () => { if (document.hidden) hideKey(); });

    const cardOf = (id) => [...$("brandsRoot")?.children || []].find((c) => c.dataset.id === id);
    /* One row open at a time. What was typed in a closed row's form stays there. */
    function openRow(card, on) {
      if (on) document.querySelectorAll("#brandsRoot .key-row.is-open").forEach((c) => { if (c !== card) openRow(c, false); });
      else if (shown?.id === card.dataset.id) hideKey();
      if (on === card.classList.contains("is-open")) return;
      card.classList.toggle("is-open", on); setFold(card);
      if (on) { passkey.prepare(); fillBrandStats(card); }
    }
    function setFold(card) {
      const on = card.classList.contains("is-open");
      card.querySelector(".key-row__open").setAttribute("aria-expanded", String(on));
      card.querySelector(".key-row__fold").inert = !on;
    }

    function brandCardHTML(b) {
      const shared = sharedDomains(b);
      const used = Number(b.month_tryons || 0).toLocaleString("en-US");
      const domains = b.allowed_domains || [];
      return `
        <div class="key-row__head">
          <button type="button" class="key-row__open" data-act="open" aria-expanded="false" aria-controls="key-${esc(b.id)}">
            <span class="brand-avatar" aria-hidden="true"${b.color ? ` style="background:${esc(b.color)};color:${onColor(b.color)}"` : ""}>${esc([...String(b.name || "?")][0].toUpperCase())}</span>
            <span class="key-row__name"><b>${esc(b.name)}</b><bdi dir="ltr">${esc(domains[0] || "אין דומיין")}${domains.length > 1 ? ` +${domains.length - 1}` : ""}</bdi></span>
          </button>
          <button type="button" class="key-pill" data-act="reveal" aria-label="הצגת המפתח של ${esc(b.name)}, עם פנים או טביעת אצבע"><span dir="ltr">${esc(hintOf(b))}</span>${LOCK}</button>
          <span class="key-row__cell"><small>נוצר</small>${dayOf(b.created_at)}</span>
          <span class="key-row__cell"><small>שימוש אחרון</small>${dayOf(b.last_used)}</span>
          <span class="key-row__cell"><small>מדידות החודש</small><span><b>${used}</b>${b.monthly_limit == null ? "" : ` / ${Number(b.monthly_limit).toLocaleString("en-US")}`}</span></span>
          <span class="brand-pill${b.active ? " is-on" : ""}">${b.active ? "פעיל" : "כבוי"}</span>
          <svg class="key-row__chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>
        </div>
        <div class="key-row__fold" id="key-${esc(b.id)}" inert><div><div class="key-row__in">
        <div class="key-box">${lockedHTML(b)}</div>
        <dl class="key-facts"><div><dt>נוצר</dt><dd>${dayOf(b.created_at)}</dd></div><div><dt>שימוש אחרון</dt><dd>${dayOf(b.last_used)}</dd></div><div><dt>מדידות החודש</dt><dd>${used}</dd></div></dl>
        ${limitBarHTML(b)}
        ${domains.length ? "" : `<p class="brand-warn">אין דומיינים מורשים, ולכן המפתח לא יעבוד באף אתר.</p>`}
        ${shared.length ? `<p class="brand-warn">הדומיין <bdi>${esc(shared.join(", "))}</bdi> רשום גם אצל מותג אחר. שם יעבוד רק קוד הטמעה עם מפתח.</p>` : ""}
        <div class="brand-stats">${brandStats[b.id] ? brandStatsHTML(brandStats[b.id]) : `<div class="brand-kpis">${skeleton.blocks(6, "sk-kpi")}</div>${skeleton.blocks(1, "sk-spark")}`}</div>
        <div class="brand-actions">
          <button class="dash-btn" type="button" data-act="dashboard">הצג בדשבורד</button>
          <button class="dash-btn" type="button" data-act="usage" aria-expanded="false">שימוש לפי סוג, 30 יום</button>
        </div>
        <div class="brand-usage" hidden></div>
        <details class="brand-settings">
          <summary>הגדרות</summary>
          <form class="brand-form" novalidate>
            <label class="brand-field"><span>שם המותג</span><input name="name" maxlength="80" value="${esc(b.name)}"></label>
            <label class="brand-field"><span>דומיינים מורשים, אחד בכל שורה</span><textarea name="domains" rows="3" dir="ltr">${esc(domains.join("\n"))}</textarea></label>
            <label class="brand-field"><span>מגבלת מדידות לחודש (ריק = ללא)</span><input name="limit" inputmode="numeric" dir="ltr" value="${b.monthly_limit ?? ""}"></label>
            <label class="brand-field"><span>שם החנות בדשבורד (ריק = שם המותג)</span><input name="store_name" maxlength="80" autocomplete="off" value="${esc(b.store_name || "")}"></label>
            <div class="brand-field brand-color"><span>צבע המותג (ריק = לפי כפתור הסל)</span>
              <div><input type="color" data-color-pick value="${esc(b.color || "#000000")}" aria-label="בחירת צבע"><input name="color" dir="ltr" maxlength="7" placeholder="#rrggbb" value="${esc(b.color || "")}"><button class="dash-btn" type="button" data-act="detect-color">זיהוי מהאתר</button></div>
            </div>
            <button class="dash-btn is-primary" type="submit">שמירה</button>
          </form>
          <div class="brand-danger">
            <button class="dash-btn" type="button" data-act="toggle">${b.active ? "כיבוי המותג" : "הפעלת המותג"}</button>
            <button class="dash-btn" type="button" data-act="rotate">החלפת מפתח</button>
            <button class="dash-btn brand-delete" type="button" data-act="delete">מחיקת המפתח</button>
          </div>
        </details>
        <p class="brand-msg" role="status"></p>
        </div></div></div>`;
    }

    function brandSummaryHTML() {
      const month = brands.reduce((n, b) => n + Number(b.month_tryons || 0), 0);
      const near = brands.filter((b) => b.monthly_limit != null && Number(b.month_tryons || 0) >= 0.8 * b.monthly_limit).length;
      return `
        <div><b>${brands.filter((b) => b.active).length}</b><span>מותגים פעילים מתוך ${brands.length}</span></div>
        <div><b>${month.toLocaleString("en-US")}</b><span>מדידות החודש, כל המותגים</span></div>
        <div class="${near ? "is-alert" : ""}"><b>${near}</b><span>מותגים קרובים למכסה</span></div>`;
    }

    /* A row's numbers are asked for when it opens. */
    async function fillBrandStats(card) {
      const box = card.querySelector(".brand-stats");
      const id = card.dataset.id;
      try {
        const data = await brandsApi(`/${id}/stats?_=` + Date.now());
        if (JSON.stringify(data) === JSON.stringify(brandStats[id])) return;
        brandStats[id] = data;
        cachePut(cacheKey("brand-stats"), brandStats);
        box.innerHTML = brandStatsHTML(data);
      } catch (err) { if (!brandStats[id]) box.innerHTML = `<p class="brand-muted">${esc(err.message)}</p>`; }
    }

    function usageTableHTML(days) {
      const kinds = USAGE_KINDS.slice();
      days.forEach((d) => Object.keys(d.kinds).forEach((k) => { if (!kinds.some((x) => x[0] === k)) kinds.push([k, k]); }));
      const total = (k) => days.reduce((n, d) => n + (d.kinds[k] || 0), 0);
      const cell = (n) => `<td>${n ? n.toLocaleString("en-US") : "·"}</td>`;
      return `<div class="table-scroll"><table class="data-table">
        <thead><tr><th>יום (UTC)</th>${kinds.map((k) => `<th>${esc(k[1])}</th>`).join("")}</tr></thead>
        <tbody><tr class="brand-total"><td>סה"כ</td>${kinds.map((k) => cell(total(k[0]))).join("")}</tr>
        ${days.map((d) => `<tr><td><bdi>${esc(d.day)}</bdi></td>${kinds.map((k) => cell(d.kinds[k[0]] || 0)).join("")}</tr>`).join("")}
        </tbody></table></div>`;
    }

    /* Draws the list card by card: one that did not change, or is open for editing, is left alone. */
    const drawn = {};
    function drawBrands(list) {
      brands = list;
      const root = $("brandsRoot"), state = $("brandsState");
      state.textContent = "אין עדיין מותגים.";
      state.hidden = list.length > 0;
      root.querySelectorAll(":scope > .sk").forEach((el) => el.remove());
      root.querySelectorAll(".key-row").forEach((c) => { if (!list.some((b) => b.id === c.dataset.id)) { delete drawn[c.dataset.id]; c.remove(); } });
      list.forEach((b, i) => {
        let card = [...root.children].find((c) => c.dataset.id === b.id);
        const sig = JSON.stringify([b, sharedDomains(b)]);
        if (!card) {
          card = document.createElement("section");
          card.className = "key-row"; card.dataset.id = b.id;
          root.insertBefore(card, root.children[i] || null);
        } else if (drawn[b.id] === sig || card.querySelector(".brand-settings[open], .brand-usage:not([hidden])") || shown?.id === b.id) return;
        drawn[b.id] = sig;
        card.innerHTML = brandCardHTML(b); setFold(card);
        if (card.classList.contains("is-open")) fillBrandStats(card);
      });
      $("brandSummary").hidden = list.length === 0;
      paint("brandSummary", brandSummaryHTML(), (html) => { $("brandSummary").innerHTML = html; });
    }

    async function loadBrands() {
      const kept = !brands.length && cacheGet(cacheKey("brands"))?.map(({ public_key, ...b }) => b);   // an older version kept the key here
      if (kept) drawBrands(kept);
      try {
        const { brands: list } = await brandsApi("?_=" + Date.now());
        cachePut(cacheKey("brands"), list);
        drawBrands(list);
      } catch (err) {
        const state = $("brandsState");
        if (!state) return;
        if (!brands.length) $("brandsRoot").innerHTML = "";
        state.textContent = err.message; state.hidden = false;
      }
    }

    /* Redraws one card, so an edit in progress on another is not lost. */
    function putBrand(card, brand, note) {
      const i = brands.findIndex((b) => b.id === brand.id);
      brands[i] = { ...brands[i], ...brand };
      delete drawn[brand.id];
      cachePut(cacheKey("brands"), brands);
      const open = !!card.querySelector(".brand-settings")?.open;
      if (shown?.id === brand.id) hideKey();
      card.innerHTML = brandCardHTML(brands[i]); setFold(card);
      card.querySelector(".brand-settings").open = open;
      paint("brandSummary", brandSummaryHTML(), (html) => { $("brandSummary").innerHTML = html; });
      fillBrandStats(card);
      card.querySelector(".brand-msg").textContent = note;
    }

    async function copyText(btn, text) {
      const was = btn.textContent;
      try { await navigator.clipboard.writeText(text); btn.textContent = "הועתק"; }
      catch { btn.textContent = "לא הועתק"; }
      setTimeout(() => { btn.textContent = was; }, 1600);
    }

    const brandFormBody = (form) => ({
      name: form.elements.name.value,
      allowed_domains: linesOf(form.elements.domains.value),
      monthly_limit: form.elements.limit.value.trim(),
      store_name: form.elements.store_name ? form.elements.store_name.value.trim() : undefined,
      /* Sent only when the form has the field, and empty on "new brand" means "read it off the site". */
      color: form.elements.color ? form.elements.color.value.trim() : undefined,
    });

    const topListHTML = (items) => items && items.length
      ? `<ol>${items.map((i) => `<li><span>${esc(i.name)}</span><b>${nfmt(i.count)}</b></li>`).join("")}</ol>`
      : `<p class="brand-muted">אין נתונים עדיין.</p>`;

    /* The store's measurements: totals, shoppers, a 30-day bar strip (sessions = measurements). */
    const nfmt = (v) => Number(v || 0).toLocaleString("en-US");
    function brandStatsHTML(data) {
      if (!data.linked) return `<p class="brand-warn">המותג לא מקושר לחנות. מלאו "שם החנות בדשבורד" בטופס כדי לראות כאן מדידות.</p>`;
      const s = data.stats, max = Math.max(1, ...s.days.map((d) => d.sessions));
      const bars = s.days.slice().reverse().map((d) =>
        `<i title="${esc(d.day)}: ${d.sessions}" style="height:${Math.max(2, Math.round((d.sessions / max) * 100))}%"></i>`).join("");
      return `
        <div class="brand-kpis">
          <div><span>מדידות</span><b>${nfmt(s.sessions)}</b></div>
          <div><span>קונים ייחודיים</span><b>${nfmt(s.users)}</b></div>
          <div><span>מדידות לקונה</span><b>${s.per_user ?? "—"}</b></div>
          <div><span>קונים פעילים, 7 ימים</span><b>${nfmt(s.active_7d)}</b></div>
          <div><span>חזרו למדוד</span><b>${s.repeat_rate == null ? "—" : s.repeat_rate + "%"}</b></div>
          <div><span>מדידה אחרונה</span><b class="brand-last">${s.last_session_at ? esc(new Date(s.last_session_at).toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short" })) : "—"}</b></div>
        </div>
        <div class="brand-tops">
          <div><h3>מידות נפוצות</h3>${topListHTML(s.top_sizes)}</div>
          <div><h3>בגדים נמדדים</h3>${topListHTML(s.top_garments)}</div>
        </div>
        <div class="spark" dir="ltr" role="img" aria-label="מדידות לכל יום, 30 הימים האחרונים">${bars}</div>
        ${s.truncated ? `<p class="brand-warn">יש יותר מ-1,000 מדידות ב-30 הימים, והמספרים מוגבלים לאלה.</p>` : ""}`;
    }

    $("brandCreate").addEventListener("submit", async (e) => {
      e.preventDefault();
      const form = e.currentTarget, msg = form.querySelector(".brand-msg"), btn = form.querySelector("button");
      btn.disabled = true; msg.textContent = "";
      try {
        const { brand } = await brandsApi("", brandFormBody(form));
        form.reset();
        await loadBrands();
        await createSheet.close(); showView("brands");
        const card = cardOf(brand.id);
        if (card) { openRow(card, true); card.scrollIntoView({ block: "nearest", behavior: "smooth" }); }
      } catch (err) { msg.textContent = err.message; }
      btn.disabled = false;
    });

    $("brandsRoot").addEventListener("input", (e) => {
      if (e.target.matches("[data-color-pick]")) e.target.closest("form").elements.color.value = e.target.value;
    });

    $("brandsRoot").addEventListener("submit", async (e) => {
      e.preventDefault();
      const card = e.target.closest(".key-row"), btn = e.target.querySelector("button");
      btn.disabled = true;
      try { putBrand(card, (await brandsApi("/" + card.dataset.id, brandFormBody(e.target))).brand, "נשמר."); }
      catch (err) { card.querySelector(".brand-msg").textContent = err.message; btn.disabled = false; }
    });

    $("brandsRoot").addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-act]");
      if (!btn) return;
      const card = btn.closest(".key-row"), id = card.dataset.id, act = btn.dataset.act;
      const b = brands.find((x) => x.id === id);
      if (act === "detect-color") {
        const msg = card.querySelector(".brand-msg"), form = btn.closest("form");
        btn.disabled = true; msg.textContent = "בודק את האתר…";
        try {
          const { color } = await brandsApi(`/${id}/detect-color`, {});
          if (color) { form.elements.color.value = color; form.querySelector("[data-color-pick]").value = color; msg.textContent = "זוהה " + color + ". לחצו שמירה כדי לקבע."; }
          else msg.textContent = "לא נמצא צבע ברור באתר. אפשר לבחור ידנית.";
        } catch (err) { msg.textContent = err.message; }
        btn.disabled = false;
        return;
      }
      if (act === "open") return openRow(card, !card.classList.contains("is-open"));
      if (act === "reveal") return revealKey(card, b);
      if (act === "hide") return hideKey();
      if (act === "copy-key") return shown && copyText(btn, shown.key);
      if (act === "copy-embed") return shown && copyText(btn, embedOf(shown.key));
      if (act === "rotate" && !confirm(`להחליף את המפתח של ${b.name}? קוד ההטמעה הקיים באתר יפסיק לעבוד עד שיוחלף.`)) return;
      if (act === "toggle" && b.active && !confirm(`לכבות את ${b.name}?`)) return;
      let typed = null;
      if (act === "delete") {
        typed = prompt(`מחיקת המפתח של ${b.name} היא לצמיתות. קוד ההטמעה באתר יפסיק לעבוד, וספירת השימוש של המותג תימחק. המדידות עצמן נשמרות.\n\nלאישור, הקלידו את שם המותג:`);
        if (typed === null) return;
      }
      btn.disabled = true;
      try {
        if (act === "delete") {
          await brandsApi(`/${id}/delete`, { confirm: typed });
          brands = brands.filter((x) => x.id !== b.id);
          cachePut(cacheKey("brands"), brands);
          card.remove();
          paint("brandSummary", brandSummaryHTML(), (html) => { $("brandSummary").innerHTML = html; });
          return;
        }
        if (act === "rotate") return putBrand(card, (await brandsApi(`/${id}/rotate-key`, {})).brand, "המפתח הוחלף. לחיצה על המפתח תציג את החדש, ואותו שמים באתר.");
        if (act === "toggle") return putBrand(card, (await brandsApi("/" + id, { active: !b.active })).brand, b.active ? "המותג כובה." : "המותג הופעל.");
        if (act === "dashboard") {
          const sel = $("storeFilter");
          if (![...sel.options].some((o) => o.value === storeOfBrand(b))) {
            card.querySelector(".brand-msg").textContent = "אין עדיין מדידות בחנות הזאת.";
          } else {
            sel.value = storeOfBrand(b);
            sel.dispatchEvent(new Event("change"));
            showView("overview");
          }
          btn.disabled = false;
          return;
        }
        const box = card.querySelector(".brand-usage");
        if (box.hidden) box.innerHTML = usageTableHTML((await brandsApi(`/${id}/usage?_=` + Date.now())).days);
        box.hidden = !box.hidden;
        btn.setAttribute("aria-expanded", String(!box.hidden));
      } catch (err) { card.querySelector(".brand-msg").textContent = err.message; }
      btn.disabled = false;
    });

    /* GET /api/admin/stats/distributions - everything the chart room draws
       (lib/distributions.js builds the bins, daily series, top garments, dots). */
    /* A parsed answer, or null. */
    async function getJson(url) {
      const res = await authedFetch(withStore(url + "_=" + Date.now()), { cache: "no-store" });
      if (res.status === 401) { await signedOut(); return null; }
      const data = await res.json().catch(() => null);
      return res.ok && data && data.ok !== false ? data : null;
    }

    async function loadDistributions() {
      const v = await refreshPanel("dist", () => getJson("/api/admin/stats/distributions?")).catch(() => null);
      if (v) lastDist = v;
      distFailed = !v;
      if (currentView === "analytics") renderAnalytics();
    }

    /* size hesitation - GET /api/admin/size-hesitation (lib/size-hesitation.js
       explains what counts as a hesitation and as the final size) */
    async function loadSizeHesitation() {
      const v = await refreshPanel("hes", () => getJson("/api/admin/size-hesitation?")).catch(() => null);
      if (v) lastHes = v;
      if (currentView === "analytics") renderAnalytics();
    }

    function renderSizeHesitation(d) {
      const set = (id, v) => { const el = $(id); if (el) el.textContent = v; };
      set("hesTotal", d.hesitations || 0);
      set("hesAvgSizes", d.avgSizesConsidered != null ? d.avgSizesConsidered : "-");
      set("hesCart", d.endedInCart || 0);
      set("hesRec", d.withRecommendation ? `${d.finalIsRecommended}/${d.withRecommendation}` : "-");

      const pending = $("hesPending");
      const empty = $("hesEmpty");
      if (pending) pending.hidden = !d.missingTable;
      if (empty) empty.hidden = !!d.missingTable || (d.hesitations || 0) > 0;

      const ranges = (d.ranges || []).slice(0, 5).map((r) => ({
        label: r.range,
        sub: (r.finals || []).length
          ? "נבחרה בסוף: " + r.finals.map((f) => `${f.size} (${f.count})`).join(", ")
          : "",
        count: r.count,
      }));
      const grid = $("hesRanges");
      if (grid) grid.innerHTML = rankListHTML(ranges, "לקוחות");

      const tbody = $("hesRows");
      if (tbody) {
        tbody.innerHTML = (d.recent || []).slice(0, 10).map((h) =>
          `<tr>` +
          `<td data-label="פריט"><span class="garment-name">${esc(h.garment)}</span></td>` +
          `<td data-label="מידה מומלצת">${h.recommended ? `<span class="size-badge">${esc(h.recommended)}</span>` : ""}</td>` +
          `<td data-label="מידות שנבדקו">${(h.sizes || []).map((s) => `<span class="size-badge">${esc(s)}</span>`).join(" ")}</td>` +
          `<td data-label="נבחרה בסוף">${h.final ? `<span class="size-badge">${esc(h.final)}</span> ` : ""}` +
            `<span class="rank-item__sub">${h.finalSource === "cart" ? "נוספה לסל" : "המידה האחרונה, בלי הוספה לסל"}</span></td>` +
          `<td data-label="תאריך ושעה" class="cell-time">${esc(timeCell(h.at))}</td>` +
          `</tr>`
        ).join("");
      }
    }

    /* cart adds - GET /api/admin/room-events?type=cart_add,cart_open (2026-11-25).
       The room writes one cart_add per add it sends to the store and one cart_open per
       click on its cart icon. The section re-reads itself every CART_REFRESH_MS while
       the page is visible, so a click in the room shows up without pressing Refresh. */
    const CART_REFRESH_MS = 15000;
    let cartTimer = null;
    async function loadCartEvents() {
      const v = await refreshPanel("cart", async () => {
        const data = await getJson("/api/admin/room-events?type=cart_add,cart_open&");
        return data && { missingTable: !!data.missingTable, ...summarizeCartEvents(Array.isArray(data.events) ? data.events : []) };
      }).catch(() => null);
      if (v && $("cartUpdated")) $("cartUpdated").textContent = "עודכן ב-" + new Date().toLocaleTimeString("he-IL");
      if (!cartTimer && $("cartAdds")) {
        // Stops itself once the dashboard is off screen (logout, 401), so a later
        // login never runs two pollers side by side.
        cartTimer = setInterval(() => {
          if (shownFor !== email || !$("cartAdds")) { clearInterval(cartTimer); cartTimer = null; return; }
          if (document.visibilityState === "visible") loadCartEvents();
        }, CART_REFRESH_MS);
      }
    }

    function summarizeCartEvents(events) {
      const adds = events.filter((e) => e.event_type === "cart_add");
      const opens = events.filter((e) => e.event_type === "cart_open");
      const byProduct = new Map();
      for (const e of adds) {
        const name = String(e.garment_name || e.garment_id || "פריט לא מזוהה").trim();
        if (!byProduct.has(name)) byProduct.set(name, { label: name, count: 0, sizes: new Map() });
        const p = byProduct.get(name);
        p.count += 1;
        const size = String(e.size || "").trim().toUpperCase();
        if (size) p.sizes.set(size, (p.sizes.get(size) || 0) + 1);
      }
      const products = [...byProduct.values()]
        .sort((a, b) => b.count - a.count)
        .map((p) => ({
          label: p.label,
          sub: [...p.sizes.entries()].sort((a, b) => b[1] - a[1]).map(([s, n]) => `${s} (${n})`).join(", "),
          count: p.count,
        }));
      return {
        adds: adds.length,
        shoppers: new Set(adds.map((e) => e.session_id).filter(Boolean)).size,
        opens: opens.length,
        products: products.slice(0, 5),
        recent: adds.slice(0, 10).map(({ garment_name, garment_id, size, created_at }) => ({ garment_name, garment_id, size, created_at })),
      };
    }

    function renderCartEvents(sum) {
      const set = (id, v) => { const el = $(id); if (el) el.textContent = v; };
      set("cartAdds", sum.adds);
      set("cartShoppers", sum.shoppers);
      set("cartOpens", sum.opens);

      const pending = $("cartPending");
      const empty = $("cartEmpty");
      if (pending) pending.hidden = !sum.missingTable;
      if (empty) empty.hidden = sum.missingTable || sum.adds > 0;

      const grid = $("cartProducts");
      if (grid) grid.innerHTML = rankListHTML(sum.products, "הוספות");

      const tbody = $("cartRows");
      if (tbody) {
        tbody.innerHTML = sum.recent.map((e) =>
          `<tr>` +
          `<td data-label="פריט"><span class="garment-name">${esc(e.garment_name || e.garment_id || "")}</span></td>` +
          `<td data-label="מידה">${e.size ? `<span class="size-badge">${esc(e.size)}</span>` : ""}</td>` +
          `<td data-label="תאריך ושעה" class="cell-time">${esc(timeCell(e.created_at))}</td>` +
          `</tr>`
        ).join("");
      }
    }

    /* ── "הצג הכל" handlers - each fetches fresh data and opens the full-page
       overlay with every item for that section (no limit). ─────────────── */
    function fullPageErrorHTML(err) {
      return `<p class="error" role="alert">${esc("טעינת הנתונים נכשלה: " + (err.message || err))}</p>`;
    }

    async function showAllUsers() {
      showFullPage("כל המשתמשים", `${skeleton.blocks(6)}`);
      try {
        const users = usersBySessionCount(await fetchAllUsers());
        $("fullPageContent").innerHTML = usersTableHTML(users);
      } catch (err) {
        $("fullPageContent").innerHTML = fullPageErrorHTML(err);
      }
    }

    async function showAllSessions() {
      showFullPage("כל הסשנים", `${skeleton.blocks(6)}`);
      try {
        const sessions = await fetchAllSessions();
        $("fullPageContent").innerHTML = sessionsTableHTML(sessions);
      } catch (err) {
        $("fullPageContent").innerHTML = fullPageErrorHTML(err);
      }
    }

    async function showAllGarments() {
      showFullPage("כל הפריטים הנלבשים", `${skeleton.blocks(6)}`);
      try {
        const items = computeGarmentStats(await fetchAllSessions());
        $("fullPageContent").innerHTML = items.length
          ? `<div class="rank-list">${rankListHTML(items, "מדידות")}</div>`
          : `<p class="empty">עדיין אין נתוני בגדים.</p>`;
      } catch (err) {
        $("fullPageContent").innerHTML = fullPageErrorHTML(err);
      }
    }

    async function showAllSizes() {
      showFullPage("כל המידות המבוקשות", `${skeleton.blocks(6)}`);
      try {
        const items = computeSizeStats(await fetchAllSessions());
        $("fullPageContent").innerHTML = items.length
          ? `<div class="rank-list">${rankListHTML(items, "בקשות")}</div>`
          : `<p class="empty">עדיין אין נתוני מידות.</p>`;
      } catch (err) {
        $("fullPageContent").innerHTML = fullPageErrorHTML(err);
      }
    }

    const btnShowAllUsers    = $("btnShowAllUsers");
    const btnShowAllSessions = $("btnShowAllSessions");
    const btnShowAllGarments = $("btnShowAllGarments");
    const btnShowAllSizes    = $("btnShowAllSizes");
    if (btnShowAllUsers)    btnShowAllUsers.addEventListener("click", showAllUsers);
    if (btnShowAllSessions) btnShowAllSessions.addEventListener("click", showAllSessions);
    if (btnShowAllGarments) btnShowAllGarments.addEventListener("click", showAllGarments);
    if (btnShowAllSizes)    btnShowAllSizes.addEventListener("click", showAllSizes);

    // Resolve the role and the remembered filter BEFORE the first load, so the
    // dashboard paints once with the right data instead of rendering every store
    // and then visibly re-rendering filtered.
    const lastRole = cacheGet(cacheKey("role")), lastStores = cacheGet(cacheKey("stores"));
    if (lastRole?.kind) applyRole(lastRole);
    if (lastRole?.kind && allStores() && lastStores) applyStores(lastStores);
    paintCached();
    if (roleKnown) showView(openedOn);
    initStoreFilter().finally(() => {
      if (selectedStore !== paintedStore) paintCached();
      loadSessions();
    });
  }

  /* ── Entry point: check existing session, show login or dashboard ────────── */
  async function init() {
    // Magic-link return: when the admin clicks the emailed link, Supabase
    // restores the session on page load and fires SIGNED_IN - load the dashboard.
    adminSupabase.auth.onAuthStateChange((event, session) => {
      // Two cases must NOT auto-open the dashboard:
      //  • recoveryInProgress - a background token refresh mid-reset would swap
      //    the half-finished reset view for the dashboard.
      //  • signInProbeInProgress - signInWithPassword fires SIGNED_IN before the
      //    authorization probe has run, so honouring it here would show the
      //    dashboard to an account that is about to be rejected.
      // This listener still matters for session restore on a fresh page load.
      if (event === "SIGNED_IN" && session && !recoveryInProgress && !signInProbeInProgress) {
        showDashboard(session.access_token, session.user?.email || "");
      }
    });

    const { data: { session } } = await adminSupabase.auth.getSession();
    // A PASSWORD_RECOVERY event can land while this await is still pending. It
    // has already rendered the reset view against a recovery session, and that
    // session is a valid one - so an unguarded check here would immediately
    // replace the reset view with the dashboard.
    if (recoveryInProgress) return;
    if (session) {
      showDashboard(session.access_token, session.user?.email || "");
    } else {
      showLogin();
    }
  }

  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", init);
  else
    init();
})();
