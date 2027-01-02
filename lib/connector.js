/* The connector's web addresses: discovery, sign-in (lib/oauth.js) and /mcp (lib/mcp.js). */
import express from "express";
import { OAuthError } from "./oauth.js";
import { passkeyHost } from "./second-factor.js";

export function mountConnector(app, { oauth, mcp, auth, limiter, page, log = console, onVercel }) {
  /* The same hosts a passkey may name, so a forged Host header cannot choose the issuer. */
  const base = (req) => passkeyHost(req, onVercel)?.origin;
  const safe = (fn) => async (req, res) => {
    res.set("Cache-Control", "no-store");
    try { await fn(req, res); }
    catch (err) {
      if (err instanceof OAuthError) return res.status(err.status).json({ error: err.error, error_description: err.message });
      log.error("[connector]", err?.message);
      res.status(500).json({ error: "server_error" });
    }
  };
  /* Claude reads these from Anthropic's servers; a browser-based checker needs CORS. No cookie is involved. */
  const open = (req, res, next) => {
    res.set({ "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Authorization, Content-Type, MCP-Protocol-Version" });
    if (req.method === "OPTIONS") return res.sendStatus(204);
    if (!base(req)) return res.status(404).json({ error: "not_found" });
    next();
  };

  app.use(["/.well-known/oauth-protected-resource", "/.well-known/oauth-authorization-server", "/oauth/register", "/oauth/token", "/mcp"], open);
  app.get(["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"], (req, res) =>
    res.json({ resource: `${base(req)}/mcp`, authorization_servers: [base(req)], bearer_methods_supported: ["header"], scopes_supported: ["tasks"], resource_name: "PEAR Tasks" }));
  app.get("/.well-known/oauth-authorization-server", (req, res) => res.json({
    issuer: base(req), authorization_endpoint: `${base(req)}/oauth/authorize`, token_endpoint: `${base(req)}/oauth/token`,
    registration_endpoint: `${base(req)}/oauth/register`, response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"], scopes_supported: ["tasks", "offline_access"],
  }));
  app.post("/oauth/register", limiter, safe((req, res) => res.status(201).json(oauth.register(req.body))));
  app.post("/oauth/token", limiter, express.urlencoded({ extended: false, limit: "16kb" }), safe(async (req, res) => res.json(await oauth.token(req.body))));

  /* The consent page. It asks nothing of the server until the owner presses yes. */
  app.get("/oauth/authorize", (req, res) => res.sendFile(page));
  app.post("/api/admin/oauth/check", ...auth, safe((req, res) => { oauth.authorization(req.body); res.json({ ok: true }); }));
  app.post("/api/admin/oauth/approve", ...auth, safe((req, res) => res.json({ ok: true, redirect: oauth.approve(req.adminUser.id, req.body) })));
  app.post("/api/admin/oauth/disconnect", ...auth, safe(async (req, res) => { await oauth.revoke(req.adminUser.id); res.json({ ok: true }); }));

  app.post("/mcp", safe(async (req, res) => {
    const token = /^Bearer (.+)$/i.exec(req.headers.authorization || "")?.[1];
    if (!token || !(await oauth.who(token))) {
      res.set("WWW-Authenticate", `Bearer resource_metadata="${base(req)}/.well-known/oauth-protected-resource"${token ? ', error="invalid_token"' : ""}`);
      return res.status(401).json({ error: "unauthorized" });
    }
    const out = await mcp(req.body);
    if (out === null) return res.sendStatus(202);
    res.json(out);
  }));
  app.all("/mcp", (req, res) => res.set("Allow", "POST").sendStatus(405));
}
