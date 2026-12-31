/* =============================================================================
   Google: each admin connects an account of their own, on their personal page
   -----------------------------------------------------------------------------
   One approval: who the account is (openid, email) and a calendar of our own in it, Meet links included.
   The permission is calendar.app.created: only calendars this app made. Google does not count it as sensitive, so
   there is no "unverified app" warning and no review by Google. Anything wider (calendar.events) brings both back.
   Events go to the "PEAR" calendar of the admin who sends the invitation; Google notifies nobody
   (sendUpdates=none), the mail goes out through Resend (lib/meetings.js).
   Env: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET. Optional: GOOGLE_REDIRECT_URI. The refresh token is kept in google_accounts
   with the calendar's id, encrypted with a key derived from the client secret, and never leaves the server.
   ============================================================================= */
import crypto from "node:crypto";
import { InputError, rowsOf } from "./admin-handler.js";

const CALENDAR = "https://www.googleapis.com/auth/calendar.app.created", SCOPE = `openid email ${CALENDAR}`;
const COOKIE = "pear_google";
const API = "https://www.googleapis.com/calendar/v3/calendars", TITLE = "PEAR";
const STATE_TTL_MS = 10 * 60_000;

const keyFor = (secret, use) => Buffer.from(crypto.hkdfSync("sha256", secret, "pear-admin", use, 32));

export function seal(value, secret) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv("aes-256-gcm", keyFor(secret, "refresh-token"), iv);
  const body = Buffer.concat([c.update(value, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString("base64");
}
export function unseal(sealed, secret) {
  const b = Buffer.from(sealed, "base64"), d = crypto.createDecipheriv("aes-256-gcm", keyFor(secret, "refresh-token"), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8");
}

/* What is kept: the refresh token and our calendar. An account connected before 31.12.2026 holds a bare token, whose
   permission is for the main calendar; it goes on working there until that person connects again. */
export const pack = (token, calendar, secret) => seal(JSON.stringify({ token, calendar }), secret);
export function unpack(sealed, secret) {
  const kept = unseal(sealed, secret);
  return kept.startsWith("{") ? JSON.parse(kept) : { token: kept, calendar: "primary" };
}

/* The callback is a plain browser navigation with no admin token. This signed, short-lived state is
   what proves which super-admin started it. Its nonce is also in a cookie of the browser that started it,
   so a link one admin sends to another cannot tie the other's Google account to the sender's page. */
const mac = (payload, secret) => crypto.createHmac("sha256", keyFor(secret, "oauth-state")).update(payload).digest("base64url");
export function signState(email, secret, nowMs, nonce) {
  const payload = Buffer.from(JSON.stringify({ e: email, x: nowMs + STATE_TTL_MS, n: nonce })).toString("base64url");
  return payload + "." + mac(payload, secret);
}
export function readState(state, secret, nowMs) {
  const [payload, sig] = String(state || "").split(".");
  const want = Buffer.from(mac(payload || "", secret)), got = Buffer.from(sig || "");
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
  const s = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  return s.x > nowMs ? { email: s.e, nonce: s.n } : null;
}
const cookieOf = (req) => String(req.headers.cookie || "").split(/;\s*/).find((c) => c.startsWith(COOKIE + "="))?.slice(COOKIE.length + 1);
/* Straight from Google's token endpoint over TLS, so its signature needs no check. */
const emailIn = (idToken) => { try { return JSON.parse(Buffer.from(idToken.split(".")[1], "base64url").toString("utf8")).email || ""; } catch { return ""; } };

export class GoogleError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

export function createGoogle({ getClient, env = process.env, now = Date.now, fetchImpl = fetch }) {
  const configured = () => Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
  const needConfig = () => { if (!configured()) throw new InputError("חסרים GOOGLE_CLIENT_ID ו-GOOGLE_CLIENT_SECRET בשרת.", 503); };

  /* Must be registered, letter for letter, on the OAuth client. A preview uses its branch's fixed address. */
  function redirectUri(req) {
    if (env.GOOGLE_REDIRECT_URI) return env.GOOGLE_REDIRECT_URI;
    const host = env.VERCEL_ENV === "preview" && env.VERCEL_BRANCH_URL ? env.VERCEL_BRANCH_URL : req.headers.host;
    return `${/^(localhost|127\.)/.test(host) ? "http" : "https"}://${host}/api/admin/google/callback`;
  }

  async function tokenCall(params) {
    const res = await fetchImpl("https://oauth2.googleapis.com/token", {
      method: "POST", signal: AbortSignal.timeout(10_000),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, ...params }).toString(),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new GoogleError(data.error || `token ${res.status}`, res.status);
    return data;
  }

  async function call(accessToken, method, path, body) {
    const res = await fetchImpl(API + path, {
      method, signal: AbortSignal.timeout(15_000),
      headers: { Authorization: `Bearer ${accessToken}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new GoogleError(data?.error?.message || `calendar ${res.status}`, res.status);
    return data;
  }
  const calendar = (auth, method, path, body) => call(auth.token, method, `/${encodeURIComponent(auth.calendar)}${path}`, body);
  const newCalendar = async (token) => (await call(token, "POST", "", { summary: TITLE })).id;

  const accounts = () => getClient().from("google_accounts");
  const me = (req) => req.adminEmail.toLowerCase();
  const accountOf = async (admin) => rowsOf(await accounts().select("*").eq("email", admin))[0] || null;
  const cookie = (req, value, seconds) => `${COOKIE}=${value}; Path=/api/admin/google; Max-Age=${seconds}; HttpOnly; SameSite=Lax${redirectUri(req).startsWith("https:") ? "; Secure" : ""}`;

  /** What the event calls below need: a token of that admin's own account, and the calendar in it. */
  async function accessToken(admin) {
    needConfig();
    const row = await accountOf(admin);
    if (!row) throw new InputError("חשבון Google לא מחובר. אפשר לחבר אותו בעמוד האישי.", 409);
    let kept;
    try { kept = unpack(row.refresh_token, env.GOOGLE_CLIENT_SECRET); }
    catch { throw new InputError("החיבור ל-Google נשמר עם סוד אחר. יש לחבר מחדש בעמוד האישי.", 409); }
    try { return { admin, refresh: kept.token, calendar: kept.calendar, token: (await tokenCall({ grant_type: "refresh_token", refresh_token: kept.token })).access_token }; }
    catch (err) {
      if (err.message === "invalid_grant") throw new InputError("החיבור ל-Google פג או בוטל. יש לחבר מחדש בעמוד האישי.", 409);
      throw err;
    }
  }

  return {
    configured, redirectUri, accessToken,

    async status(req) {
      const row = await accountOf(me(req));
      return { configured: configured(), connected: Boolean(row), email: row?.google_email || null, since: row?.connected_at || null, redirect_uri: redirectUri(req) };
    },

    connectUrl(req, res) {
      needConfig();
      const nonce = crypto.randomBytes(16).toString("hex");
      res.set("Set-Cookie", cookie(req, nonce, STATE_TTL_MS / 1000));
      return "https://accounts.google.com/o/oauth2/v2/auth?" + new URLSearchParams({
        client_id: env.GOOGLE_CLIENT_ID, redirect_uri: redirectUri(req), response_type: "code", scope: SCOPE,
        access_type: "offline", prompt: "consent", state: signState(me(req), env.GOOGLE_CLIENT_SECRET, now(), nonce),
      });
    },

    /** -> "connected", or the reason it did not connect. */
    async finish(req, res) {
      if (!configured()) return "unconfigured";
      const state = readState(req.query.state, env.GOOGLE_CLIENT_SECRET, now());
      if (!state || cookieOf(req) !== state.nonce) return "expired";
      res.set("Set-Cookie", cookie(req, "", 0));
      if (req.query.error || !req.query.code) return "denied";
      const tokens = await tokenCall({ grant_type: "authorization_code", code: String(req.query.code), redirect_uri: redirectUri(req) });
      if (!tokens.refresh_token || !String(tokens.scope || "").split(" ").includes(CALENDAR)) return "no_permission";
      const google_email = (emailIn(tokens.id_token) || "Google").slice(0, 200), before = await accountOf(state.email);
      let id = null;
      try {
        /* The same account again keeps its PEAR calendar, if it is still there. */
        if (before?.google_email === google_email) {
          try { id = unpack(before.refresh_token, env.GOOGLE_CLIENT_SECRET).calendar; } catch { /* sealed with another secret */ }
          if (id === "primary") id = null;
          if (id) await calendar({ token: tokens.access_token, calendar: id }, "GET", "").catch((err) => { if (err.status !== 404 && err.status !== 410) throw err; id = null; });
        }
        id = id || await newCalendar(tokens.access_token);
      } catch (err) { if (err.status === 403) return "api_disabled"; throw err; }
      rowsOf(await accounts().upsert({
        email: state.email, google_email,
        refresh_token: pack(tokens.refresh_token, id, env.GOOGLE_CLIENT_SECRET), connected_at: new Date(now()).toISOString(),
      }).select("email"));
      return "connected";
    },

    /** Our copy is deleted first; asking Google to cancel the permission as well is best effort. */
    async disconnect(req) {
      const [row] = rowsOf(await accounts().delete().eq("email", me(req)).select("refresh_token"));
      if (!row || !configured()) return;
      try {
        await fetchImpl("https://oauth2.googleapis.com/revoke", { method: "POST", signal: AbortSignal.timeout(8_000),
          headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: unpack(row.refresh_token, env.GOOGLE_CLIENT_SECRET).token }).toString() });
      } catch { /* it stays listed in the Google account, with nobody holding the token */ }
    },

    /** Someone who deleted the PEAR calendar gets a new one with the next meeting. */
    async insertEvent(auth, event) {
      const insert = () => calendar(auth, "POST", "/events?conferenceDataVersion=1&sendUpdates=none", event);
      try { return await insert(); }
      catch (err) {
        if (err.status !== 404 || auth.calendar === "primary") throw err;
        auth.calendar = await newCalendar(auth.token);
        rowsOf(await accounts().update({ refresh_token: pack(auth.refresh, auth.calendar, env.GOOGLE_CLIENT_SECRET) }).eq("email", auth.admin).select("email"));
        return insert();
      }
    },
    patchEvent: (auth, id, event) => calendar(auth, "PATCH", `/events/${id}?conferenceDataVersion=1&sendUpdates=none`, event),
    /** Google writes to nobody about it. An event that is already gone counts as deleted. -> false when our calendar never
        had it: it is in the main calendar, from before that person connected again, and out of our reach. */
    deleteEvent: (auth, id) => calendar(auth, "DELETE", `/events/${id}?sendUpdates=none`).then(() => true, (err) => {
      if (err.status !== 404 && err.status !== 410) throw err;
      return err.status === 410 || auth.calendar === "primary";
    }),
    getEvent: (auth, id) => calendar(auth, "GET", `/events/${id}`),
  };
}
