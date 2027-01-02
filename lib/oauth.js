/* =============================================================================
   Sign-in for the Claude connector (/mcp): a small OAuth 2.1 server
   -----------------------------------------------------------------------------
   Claude registers itself, sends the owner to /oauth/authorize, and the owner says
   yes there while signed in to the admin (password and passkey, requireAdminAuth).
   Claude then holds its own tokens; no key is ever typed, pasted or shown.

   Nothing new is stored in a table and there is no new secret: client ids, codes and
   tokens are signed with a key derived from a secret the server already has. The one
   thing kept is the list of a person's connections, in their Supabase app_metadata:
     mcp_grants: [{ id, n, at }]
   A connection that is not on that list opens nothing, so "disconnect" and a reused
   code or refresh token end it at once. Only the owners (ADMIN_EMAILS) can connect.
   ============================================================================= */
import crypto from "node:crypto";

export const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const LOOPBACK = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?\/[A-Za-z0-9/_-]*$/;
export const allowedRedirect = (u) => typeof u === "string" && u.length <= 300 && (u === CALLBACK || LOOPBACK.test(u));
/* Claude Code picks a new port every time, so a loopback address matches without it. */
const noPort = (u) => u.replace(/^(http:\/\/(?:localhost|127\.0\.0\.1)):\d+/, "$1");

const CODE_MS = 60_000, ACCESS_MS = 3600_000, REFRESH_MS = 90 * 24 * 3600_000, RETRY_MS = 60_000, MAX_GRANTS = 10;
export class OAuthError extends Error {
  constructor(error, message, status = 400) { super(message); this.error = error; this.status = status; }
}

export function createOAuth({ getAuth, secret, adminEmails = [], now = Date.now }) {
  const key = secret ? crypto.createHmac("sha256", secret).update("pear-admin mcp v1").digest() : null;
  const owners = adminEmails.map((e) => e.toLowerCase());
  const need = () => { if (!key) throw new OAuthError("temporarily_unavailable", "not configured", 503); };
  const mac = (body) => crypto.createHmac("sha256", key).update(body).digest("base64url");
  const sign = (payload) => { need(); const body = Buffer.from(JSON.stringify(payload)).toString("base64url"); return `${body}.${mac(body)}`; };
  /* The payload of a token of this type that is signed here and still in time, else null. */
  function open(token, type) {
    need();
    const [body, sig, extra] = String(token || "").split(".");
    if (!body || !sig || extra !== undefined) return null;
    const a = Buffer.from(sig), b = Buffer.from(mac(body));
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    let p; try { p = JSON.parse(Buffer.from(body, "base64url").toString("utf8")); } catch { return null; }
    return p.t === type && (p.exp === undefined || p.exp > now()) ? p : null;
  }

  async function userOf(id) {
    const { data, error } = await getAuth().auth.admin.getUserById(id);
    if (error && error.status !== 404) throw new Error(`getUserById: ${error.message}`);
    const user = data?.user;
    return user && owners.includes(String(user.email || "").toLowerCase()) ? user : null;
  }
  const grantsOf = (user) => Array.isArray(user?.app_metadata?.mcp_grants) ? user.app_metadata.mcp_grants : [];
  async function keep(userId, grants) {
    const { error } = await getAuth().auth.admin.updateUserById(userId, { app_metadata: { mcp_grants: grants.slice(-MAX_GRANTS) } });
    if (error) throw new Error(`updateUserById: ${error.message}`);
  }

  function client(clientId) {
    const c = open(clientId, "client");
    if (!c) throw new OAuthError("invalid_client", "unknown client");
    return c;
  }

  /** The request Claude sent to /oauth/authorize, checked. */
  function authorization(q) {
    const c = client(q?.client_id);
    if (!allowedRedirect(q.redirect_uri) || !c.r.map(noPort).includes(noPort(q.redirect_uri))) throw new OAuthError("invalid_request", "redirect_uri is not allowed");
    if (q.response_type !== "code") throw new OAuthError("unsupported_response_type", "only code");
    if (q.code_challenge_method !== "S256" || !/^[A-Za-z0-9_-]{43,128}$/.test(q.code_challenge || "")) throw new OAuthError("invalid_request", "PKCE with S256 is required");
    return { clientId: q.client_id, redirectUri: q.redirect_uri, challenge: q.code_challenge, state: typeof q.state === "string" ? q.state.slice(0, 2000) : "" };
  }

  const pair = (u, g, n) => ({
    access_token: sign({ t: "access", u, g, exp: now() + ACCESS_MS }), token_type: "Bearer", expires_in: ACCESS_MS / 1000,
    refresh_token: sign({ t: "refresh", u, g, n, exp: now() + REFRESH_MS }), scope: "tasks",
  });

  return {
    register(body) {
      const uris = body?.redirect_uris;
      if (!Array.isArray(uris) || !uris.length || uris.length > 5 || !uris.every(allowedRedirect)) throw new OAuthError("invalid_redirect_uri", "only Claude's callback or a loopback address");
      return {
        client_id: sign({ t: "client", r: uris, j: crypto.randomUUID() }), redirect_uris: uris,
        token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
      };
    },
    authorization,

    /** The owner said yes: where to send them back, with a code that lives one minute. */
    approve(userId, q) {
      const a = authorization(q), url = new URL(a.redirectUri);
      url.searchParams.set("code", sign({ t: "code", u: userId, g: crypto.randomUUID(), r: a.redirectUri, c: a.challenge, cl: mac(a.clientId), exp: now() + CODE_MS }));
      if (a.state) url.searchParams.set("state", a.state);
      return url.toString();
    },

    async token(body) {
      const b = body || {};
      const no = () => new OAuthError("invalid_grant", "the code or token is not valid any more");
      if (b.grant_type === "authorization_code") {
        client(b.client_id);
        const p = open(b.code, "code");
        const challenge = crypto.createHash("sha256").update(String(b.code_verifier || "")).digest("base64url");
        if (!p || p.cl !== mac(b.client_id) || p.r !== b.redirect_uri || p.c !== challenge) throw no();
        const user = await userOf(p.u);
        if (!user) throw no();
        const grants = grantsOf(user);
        if (grants.some((g) => g.id === p.g)) { await keep(p.u, grants.filter((g) => g.id !== p.g)); throw no(); }   // a code used twice
        await keep(p.u, [...grants, { id: p.g, n: 1, at: now() }]);
        return pair(p.u, p.g, 1);
      }
      if (b.grant_type === "refresh_token") {
        const p = open(b.refresh_token, "refresh");
        if (!p) throw no();
        const user = await userOf(p.u), grants = grantsOf(user), g = grants.find((x) => x.id === p.g);
        if (!user || !g) throw no();
        /* An answer that got lost is asked for again at once; an old token later means someone else holds it. */
        if (p.n === g.n - 1 && now() - g.at < RETRY_MS) return pair(p.u, p.g, g.n);
        if (p.n !== g.n) { await keep(p.u, grants.filter((x) => x !== g)); throw no(); }
        await keep(p.u, grants.map((x) => x === g ? { id: g.id, n: g.n + 1, at: now() } : x));
        return pair(p.u, p.g, g.n + 1);
      }
      throw new OAuthError("unsupported_grant_type", "authorization_code or refresh_token");
    },

    /** The owner behind an access token, or null. */
    async who(token) {
      const p = open(token, "access");
      if (!p) return null;
      const user = await userOf(p.u);
      return user && grantsOf(user).some((g) => g.id === p.g) ? { id: user.id, email: user.email.toLowerCase() } : null;
    },
    revoke: (userId) => keep(userId, []),
  };
}
