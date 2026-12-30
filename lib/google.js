/* =============================================================================
   Google Calendar, connected once by a super-admin (scope: calendar.events only)
   -----------------------------------------------------------------------------
   Events go to the primary calendar of the account that connected; Google notifies nobody
   (sendUpdates=none), the mail goes out through Resend (lib/meetings.js).
   Env: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET. Optional: GOOGLE_REDIRECT_URI. The refresh token is kept in google_connection,
   encrypted with a key derived from the client secret, and never leaves the server.
   ============================================================================= */
import crypto from "node:crypto";
import { InputError, rowsOf } from "./admin-handler.js";

const SCOPE = "https://www.googleapis.com/auth/calendar.events";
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
   what proves a super-admin started it. */
const mac = (payload, secret) => crypto.createHmac("sha256", keyFor(secret, "oauth-state")).update(payload).digest("base64url");
export function signState(email, secret, nowMs) {
  const payload = Buffer.from(JSON.stringify({ e: email, x: nowMs + STATE_TTL_MS, n: crypto.randomBytes(8).toString("hex") })).toString("base64url");
  return payload + "." + mac(payload, secret);
}
export function readState(state, secret, nowMs) {
  const [payload, sig] = String(state || "").split(".");
  const want = Buffer.from(mac(payload || "", secret)), got = Buffer.from(sig || "");
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
  const s = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  return s.x > nowMs ? s.e : null;
}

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

  const connection = async () => (rowsOf(await getClient().from("google_connection").select("*").eq("id", 1)) || [])[0] || null;

  async function accessToken() {
    needConfig();
    const row = await connection();
    if (!row) throw new InputError("Google עדיין לא מחובר. יש ללחוץ על \"חיבור Google\".", 409);
    let refresh;
    try { refresh = unseal(row.refresh_token, env.GOOGLE_CLIENT_SECRET); }
    catch { throw new InputError("החיבור ל-Google נשמר עם סוד אחר. יש לחבר מחדש.", 409); }
    try { return (await tokenCall({ grant_type: "refresh_token", refresh_token: refresh })).access_token; }
    catch (err) {
      if (err.message === "invalid_grant") throw new InputError("החיבור ל-Google פג או בוטל. יש לחבר מחדש.", 409);
      throw err;
    }
  }

  return {
    configured, redirectUri, accessToken,

    async status(req) {
      const row = await connection();
      return { configured: configured(), connected: Boolean(row), email: row?.email || null, redirect_uri: redirectUri(req) };
    },

    connectUrl(req, adminEmail) {
      needConfig();
      return "https://accounts.google.com/o/oauth2/v2/auth?" + new URLSearchParams({
        client_id: env.GOOGLE_CLIENT_ID, redirect_uri: redirectUri(req), response_type: "code", scope: SCOPE,
        access_type: "offline", prompt: "consent", state: signState(adminEmail, env.GOOGLE_CLIENT_SECRET, now()),
      });
    },

    /** -> "connected", or the reason it did not connect. */
    async finish(req) {
      if (!configured()) return "unconfigured";
      const admin = readState(req.query.state, env.GOOGLE_CLIENT_SECRET, now());
      if (!admin) return "expired";
      if (req.query.error || !req.query.code) return "denied";
      const tokens = await tokenCall({ grant_type: "authorization_code", code: String(req.query.code), redirect_uri: redirectUri(req) });
      if (!tokens.refresh_token || !String(tokens.scope || "").split(" ").includes(SCOPE)) return "no_permission";
      let mine;
      /* One read proves the calendar answers. A primary calendar is titled with its owner's address. */
      try { mine = await calendar(tokens.access_token, "GET", "/events?maxResults=1&fields=summary"); }
      catch (err) { if (err.status === 403) return "api_disabled"; throw err; }
      rowsOf(await getClient().from("google_connection").upsert({
        id: 1, email: String(mine.summary || "Google").slice(0, 200), refresh_token: seal(tokens.refresh_token, env.GOOGLE_CLIENT_SECRET),
        connected_by: admin, connected_at: new Date(now()).toISOString(),
      }));
      return "connected";
    },

    insertEvent: (token, event) => calendar(token, "POST", "/events?conferenceDataVersion=1&sendUpdates=none", event),
    patchEvent: (token, id, event) => calendar(token, "PATCH", `/events/${id}?conferenceDataVersion=1&sendUpdates=none`, event),
    getEvent: (token, id) => calendar(token, "GET", `/events/${id}`),
  };
}
