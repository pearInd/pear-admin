import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import express from "express";
import { mountConnector } from "../lib/connector.js";
import { createOAuth, CALLBACK } from "../lib/oauth.js";
import { createMcp } from "../lib/mcp.js";

const OWNER = "owner@example.com";
function db() {
  const data = { tasks: [], task_notes: [] };
  const from = (name) => {
    let op = "select", payload, filters = [];
    const run = () => {
      const match = (r) => filters.every(([k, v]) => r[k] === v);
      if (op === "insert") { const row = { id: crypto.randomUUID(), created_at: new Date().toISOString(), ...payload }; data[name].push(row); return [row]; }
      const rows = data[name].filter(match);
      if (op === "update") rows.forEach((r) => Object.assign(r, payload));
      return structuredClone(rows);
    };
    const q = { select: () => q, order: () => q, eq: (k, v) => (filters.push([k, v]), q), range: () => q,
      insert: (p) => (op = "insert", payload = p, q), update: (p) => (op = "update", payload = p, q),
      then: (ok, no) => Promise.resolve({ data: run(), error: null }).then(ok, no) };
    return q;
  };
  return { data, from };
}

async function setup() {
  let time = 1_800_000_000_000;
  const now = () => time;
  const users = { u1: { id: "u1", email: OWNER, app_metadata: {} }, u2: { id: "u2", email: "someone@example.com", app_metadata: {} } };
  const auth = { auth: { admin: {
    getUserById: async (id) => ({ data: { user: structuredClone(users[id]) }, error: null }),
    updateUserById: async (id, { app_metadata }) => (Object.assign(users[id].app_metadata, app_metadata), { error: null }),
  } } };
  const store = db();
  const app = express();
  app.use(express.json());
  const signedIn = (req, res, next) => { const id = req.headers["x-test-user"]; if (!id) return res.status(401).json({}); req.adminUser = users[id]; next(); };
  const oauth = createOAuth({ getAuth: () => auth, secret: "test-secret", adminEmails: [OWNER], now });
  mountConnector(app, { oauth, mcp: createMcp({ getClient: () => store, now }), auth: [signedIn], limiter: (_q, _s, n) => n(), page: "/dev/null", onVercel: false, log: { error() {} } });
  const server = app.listen(0);
  const port = server.address().port, url = `http://localhost:${port}`;
  const http = async (path, { body, headers = {}, form, method = body || form ? "POST" : "GET" } = {}) => {
    const res = await fetch(url + path, { method, headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
      body: form ? new URLSearchParams(form) : body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: /^[[{]/.test(text) ? JSON.parse(text) : null };
  };
  return { http, url, users, store, server, pass: (ms) => { time += ms; } };
}

async function connect({ http }, user = "u1", redirect = CALLBACK) {
  const client = (await http("/oauth/register", { body: { redirect_uris: [redirect] } })).body.client_id;
  const verifier = crypto.randomBytes(40).toString("base64url");
  const request = { client_id: client, redirect_uri: redirect, response_type: "code", code_challenge_method: "S256",
    code_challenge: crypto.createHash("sha256").update(verifier).digest("base64url"), state: "s1" };
  const yes = await http("/api/admin/oauth/approve", { body: request, headers: { "x-test-user": user } });
  const code = new URL(yes.body.redirect).searchParams.get("code");
  const form = { grant_type: "authorization_code", client_id: client, code, redirect_uri: redirect, code_verifier: verifier };
  return { client, form, verifier, redirect: yes.body.redirect, token: await http("/oauth/token", { form }) };
}
const rpc = (s, token, method, params, id = 1) => s.http("/mcp", { body: { jsonrpc: "2.0", id, method, params }, headers: { Authorization: `Bearer ${token}` } });
const call = async (s, token, name, args) => {
  const r = (await rpc(s, token, "tools/call", { name, arguments: args })).body.result;
  return { error: r.isError ? r.content[0].text : null, out: r.isError ? null : JSON.parse(r.content[0].text) };
};

test("discovery: /mcp answers 401 and points at the sign-in", async () => {
  const s = await setup();
  try {
    const no = await s.http("/mcp", { body: { jsonrpc: "2.0", id: 1, method: "initialize" } });
    assert.equal(no.status, 401);
    assert.match(no.headers.get("www-authenticate"), /resource_metadata="http:\/\/localhost:\d+\/\.well-known\/oauth-protected-resource"/);
    const res = (await s.http("/.well-known/oauth-protected-resource")).body;
    assert.equal(res.resource, `${s.url}/mcp`);
    const meta = (await s.http("/.well-known/oauth-authorization-server")).body;
    assert.deepEqual(meta.code_challenge_methods_supported, ["S256"]);
    assert.equal(meta.registration_endpoint, `${s.url}/oauth/register`);
    assert.equal((await s.http("/oauth/register", { body: { redirect_uris: ["https://evil.example/cb"] } })).status, 400);
    assert.equal((await s.http("/mcp", { headers: {} })).status, 405);
  } finally { s.server.close(); }
});

test("sign-in: PKCE, one use per code, owners only, rotation and disconnect", async () => {
  const s = await setup();
  try {
    const c = await connect(s);
    assert.equal(c.token.status, 200);
    const { access_token, refresh_token } = c.token.body;
    assert.equal((await rpc(s, access_token, "tools/list")).body.result.tools.length, 3);
    assert.equal((await rpc(s, access_token + "x", "tools/list")).status, 401);
    assert.equal((await rpc(s, refresh_token, "tools/list")).status, 401);
    assert.equal((await s.http("/oauth/token", { form: { ...c.form, code_verifier: "wrong" } })).body.error, "invalid_grant");

    const next = await s.http("/oauth/token", { form: { grant_type: "refresh_token", refresh_token } });
    assert.equal(next.status, 200);
    assert.equal((await s.http("/oauth/token", { form: { grant_type: "refresh_token", refresh_token } })).status, 200, "a lost answer is asked for again");
    s.pass(3_600_001);
    assert.equal((await rpc(s, access_token, "ping")).status, 401, "the access token ends after an hour");
    const third = await s.http("/oauth/token", { form: { grant_type: "refresh_token", refresh_token: next.body.refresh_token } });
    assert.equal(third.status, 200);
    s.pass(120_000);
    assert.equal((await s.http("/oauth/token", { form: { grant_type: "refresh_token", refresh_token } })).body.error, "invalid_grant");
    assert.equal((await rpc(s, third.body.access_token, "ping")).status, 401, "an old refresh token ends the connection");

    const again = await connect(s);
    assert.equal((await s.http("/oauth/token", { form: again.form })).body.error, "invalid_grant", "a code works once");
    assert.equal((await rpc(s, again.token.body.access_token, "ping")).status, 401);

    const last = await connect(s, "u1", "http://localhost:3118/callback");
    assert.equal(last.token.status, 200);
    await s.http("/api/admin/oauth/disconnect", { method: "POST", headers: { "x-test-user": "u1" } });
    assert.equal((await rpc(s, last.token.body.access_token, "ping")).status, 401);
    assert.equal((await connect(s, "u2")).token.status, 400, "not an owner");
  } finally { s.server.close(); }
});

test("tools: read, add once, update, done needs proof", async () => {
  const s = await setup();
  try {
    const t = (await connect(s)).token.body.access_token;
    const init = (await rpc(s, t, "initialize", { protocolVersion: "2025-06-18" })).body.result;
    assert.equal(init.protocolVersion, "2025-06-18");
    assert.equal((await s.http("/mcp", { body: { jsonrpc: "2.0", method: "notifications/initialized" }, headers: { Authorization: `Bearer ${t}` } })).status, 202);

    const made = await call(s, t, "create_task", { role: "finance", title: "מודל תמחור" });
    assert.equal(made.out.task.role, "finance");
    assert.equal(made.out.task.status, "todo");
    assert.equal(made.out.task.added_by, "channel:finance");
    assert.ok(made.out.task.updated_at);
    assert.equal((await call(s, t, "create_task", { role: "finance", title: "מודל תמחור" })).out.already_there, true);
    assert.equal(s.store.data.tasks.length, 1);
    assert.match((await call(s, t, "create_task", { role: "boss", title: "x" })).error, /role must be/);

    const id = made.out.task.id;
    assert.match((await call(s, t, "update_task", { role: "finance", id, status: "done" })).error, /proof/);
    assert.equal(s.store.data.tasks[0].status, "todo");
    const done = await call(s, t, "update_task", { role: "finance", id, status: "done", proof: "נשלח" });
    assert.equal(done.out.task.status, "done");
    assert.ok(done.out.task.done_at);
    assert.equal((await call(s, t, "list_tasks", {})).out.total, 0);
    assert.equal((await call(s, t, "list_tasks", { include_closed: true, role: "finance" })).out.total, 1);
    assert.deepEqual((await call(s, t, "list_tasks", { id })).out.notes.map((n) => n.kind), ["proof"]);
    await call(s, t, "update_task", { role: "finance", id, status: "doing", note: "נפתח שוב" });
    assert.equal(s.store.data.tasks[0].done_at, null);
    assert.deepEqual(s.store.data.task_notes.map((n) => n.kind), ["proof", "event", "note"]);
  } finally { s.server.close(); }
});
