/* =============================================================================
   Google: each admin connects an account of their own, on their personal page
   -----------------------------------------------------------------------------
   One approval: who the account is (openid, email) and its calendar events, Meet links included.
   Events go to the primary calendar of the admin who sends the invitation; Google notifies nobody
   (sendUpdates=none), the mail goes out through Resend (lib/meetings.js).
   Env: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET. Optional: GOOGLE_REDIRECT_URI. The refresh token is kept in google_accounts,
   encrypted with a key derived from the client secret, and never leaves the server.
   ============================================================================= */
import crypto from "node:crypto";
import { InputError, rowsOf } from "./admin-handler.js";

const CALENDAR = "https://www.googleapis.com/auth/calendar.events", SCOPE = `openid email ${CALENDAR}`;
const COOKIE = "pear_google";
const API = "https://www.googleapis.com/calendar/v3/calendars/primary";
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

  async function calendar(accessToken, method, path, body) {
    const res = await fetchImpl(API + path, {
      method, signal: AbortSignal.timeout(15_000),
      headers: { Authorization: `Bearer ${accessToken}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new GoogleError(data?.error?.message || `calendar ${res.status}`, res.status);
    return data;
  }

  const accounts = () => getClient().from("google_accounts");
  const me = (req) => req.adminEmail.toLowerCase();
  const accountOf = async (admin) => rowsOf(await accounts().select("*").eq("email", admin))[0] || null;
  const cookie = (req, value, seconds) => `${COOKIE}=${value}; Path=/api/admin/google; Max-Age=${seconds}; HttpOnly; SameSite=Lax${redirectUri(req).startsWith("https:") ? "; Secure" : ""}`;

  /** A calendar token of that admin's own account. */
  async function accessToken(admin) {
    needConfig();
    const row = await accountOf(admin);
    if (!row) throw new InputError("חשבון Google לא מחובר. אפשר לחבר אותו בעמוד האישי.", 409);
    let refresh;
    try { refresh = unseal(row.refresh_token, env.GOOGLE_CLIENT_SECRET); }
    catch { throw new InputError("החיבור ל-Google נשמר עם סוד אחר. יש לחבר מחדש בעמוד האישי.", 409); }
    try { return (await tokenCall({ grant_type: "refresh_token", refresh_token: refresh })).access_token; }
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
      /* One read proves the calendar answers. */
      try { await calendar(tokens.access_token, "GET", "/events?maxResults=1&fields=summary"); }
      catch (err) { if (err.status === 403) return "api_disabled"; throw err; }
      rowsOf(await accounts().upsert({
        email: state.email, google_email: (emailIn(tokens.id_token) || "Google").slice(0, 200),
        refresh_token: seal(tokens.refresh_token, env.GOOGLE_CLIENT_SECRET), connected_at: new Date(now()).toISOString(),
      }).select("email"));
      return "connected";
    },

    /** Our copy is deleted first; asking Google to cancel the permission as well is best effort. */
    async disconnect(req) {
      const [row] = rowsOf(await accounts().delete().eq("email", me(req)).select("refresh_token"));
      if (!row || !configured()) return;
      try {
        await fetchImpl("https://oauth2.googleapis.com/revoke", { method: "POST", signal: AbortSignal.timeout(8_000),
          headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: unseal(row.refresh_token, env.GOOGLE_CLIENT_SECRET) }).toString() });
      } catch { /* it stays listed in the Google account, with nobody holding the token */ }
    },

    insertEvent: (token, event) => calendar(token, "POST", "/events?conferenceDataVersion=1&sendUpdates=none", event),
    patchEvent: (token, id, event) => calendar(token, "PATCH", `/events/${id}?conferenceDataVersion=1&sendUpdates=none`, event),
    /** Google writes to nobody about it. An event that is already gone counts as deleted. */
    deleteEvent: (token, id) => calendar(token, "DELETE", `/events/${id}?sendUpdates=none`).catch((err) => { if (err.status !== 404 && err.status !== 410) throw err; }),
    getEvent: (token, id) => calendar(token, "GET", `/events/${id}`),
  };
}
