import test from "node:test";
import assert from "node:assert/strict";
import { cleanProfile, createProfileHandlers } from "../lib/profile.js";
import { createGoogle, seal, unpack } from "../lib/google.js";

const NOW = Date.parse("2026-12-31T08:00:00Z"), silent = { log() {}, error() {} };
const env = { GOOGLE_CLIENT_ID: "gid", GOOGLE_CLIENT_SECRET: "gsec" };

/* Tables keyed by email, enough of the query builder for these handlers. */
function db() {
  const t = { admin_profiles: {}, google_accounts: {}, admin_people: {} };
  return { t, from(name) {
    let op = "read", row, email;
    const q = { select: () => q, delete: () => (op = "delete", q), upsert: (r) => (op = "upsert", row = r, q), update: (r) => (op = "update", row = r, q), eq: (k, v) => { assert.equal(k, "email"); email = v; return q; },
      then: (ok, no) => Promise.resolve().then(() => {
        if (op === "upsert") { t[name][row.email] = { ...row }; return { data: [row], error: null }; }
        assert.ok(email, "every read and delete names one admin");
        const hit = t[name][email]; if (op === "update") Object.assign(hit, row); if (op === "delete") delete t[name][email];
        return { data: hit ? [structuredClone(hit)] : [], error: null };
      }).then(ok, no) };
    return q;
  } };
}
function setup({ scope = "openid email https://www.googleapis.com/auth/calendar.app.created", google: answer } = {}) {
  const store = db(), calls = [];
  const google = createGoogle({ getClient: () => store, env, now: () => NOW, fetchImpl: async (u, o = {}) => {
    calls.push([String(u), String(o.body || "")]);
    const id = "x." + Buffer.from(JSON.stringify({ email: "private@gmail.com" })).toString("base64url") + ".y";
    if (/googleapis\.com\/calendar/.test(u)) { const a = answer?.(o.method, String(u)) ?? [200, { id: "cal-1@group" }]; return new Response(JSON.stringify(a[1] || {}), { status: a[0] }); }
    return new Response(JSON.stringify(/\/token$/.test(u) ? { access_token: "AT", refresh_token: "RT", scope, id_token: id } : {}));
  } });
  const h = createProfileHandlers({ getClient: () => store, google, now: () => NOW, log: silent });
  const call = async (name, adminEmail, req = {}) => {
    const r = { status: 200, headers: {} };
    await h[name]({ adminEmail, query: {}, body: {}, params: {}, ...req, headers: { host: "admin.pear-ai.io", ...req.headers } },
      { set(k, v) { r.headers[k] = v; }, status(c) { r.status = c; return this; }, json(b) { r.body = b; }, redirect(_c, to) { r.to = to; } });
    return r;
  };
  return { store, google, call, calls };
}

test("fields: cleaned, bounded, and only the known ones", () => {
  assert.deepEqual(cleanProfile({ full_name: "  A  B ", phone: "+972 50-000-0000", birthday: "2000-02-29", work_days: [4, 0, 0], linkedin: "www.linkedin.com/in/a", meeting_duration: "30", meeting_lang: "en", email: "x@y.z", admin: true }, NOW),
    { full_name: "A B", phone: "+972 50-000-0000", birthday: "2000-02-29", work_days: [0, 4], linkedin: "https://www.linkedin.com/in/a", meeting_duration: 30, meeting_lang: "en" });
  assert.deepEqual(cleanProfile({ city: " " }, NOW), { city: null });
  for (const bad of [{ birthday: "2001-02-29" }, { birthday: "2030-01-01" }, { phone: "abc" }, { linkedin: "javascript:alert(1)" }, { linkedin: "evil.com/linkedin.com/a" }, { work_days: [7] }, { work_from: "25:00" }, { personal_email: "a" }, { notes: "x".repeat(5001) }])
    assert.throws(() => cleanProfile(bad, NOW), undefined, JSON.stringify(bad));
});

test("each admin gets only their own page, whatever address the request carries", async () => {
  const { call, store } = setup();
  await call("save", "Yair@pear.test", { body: { notes: "secret", city: "A" } });
  await call("save", "itai@pear.test", { body: { notes: "mine", email: "yair@pear.test" } });
  const theirs = await call("show", "itai@pear.test", { query: { email: "yair@pear.test" }, params: { email: "yair@pear.test" }, body: { email: "yair@pear.test" } });
  assert.deepEqual(theirs.body.details, { notes: "mine" });
  assert.ok(!JSON.stringify(theirs.body).includes("secret"));
  assert.deepEqual(store.t.admin_profiles["yair@pear.test"].details, { notes: "secret", city: "A" });
  await call("save", "yair@pear.test", { body: { city: "" } });
  assert.deepEqual((await call("show", "yair@pear.test")).body.details, { notes: "secret" });
});

test("hours must run forward, also when only one end is sent", async () => {
  const { call } = setup();
  await call("save", "a@b.co", { body: { work_from: "09:00" } });
  assert.equal((await call("save", "a@b.co", { body: { work_to: "08:00" } })).status, 400);
});

async function connect(s, who, tweak = {}) {
  const r = await s.call("googleConnect", who), state = new URL(r.body.url).searchParams.get("state");
  return s.call("googleCallback", undefined, { query: { state, code: "c", ...tweak.query }, headers: { cookie: tweak.cookie ?? r.headers["Set-Cookie"].split(";")[0] } });
}
test("Google: one approval ties the account to whoever started it, and to nobody else", async () => {
  const s = setup();
  assert.equal((await connect(s, "yair@pear.test")).to, "/?google=connected#profile");
  assert.equal((await s.call("show", "yair@pear.test")).body.google.email, "private@gmail.com");
  const other = (await s.call("show", "itai@pear.test")).body.google;
  assert.deepEqual([other.connected, other.email], [false, null]);
  assert.ok(!JSON.stringify(s.store.t).includes('"RT"'));
  assert.equal((await s.google.accessToken("yair@pear.test")).token, "AT");
  await assert.rejects(s.google.accessToken("itai@pear.test"), /לא מחובר/);
});

test("Google: a link opened in another browser, a refusal or a missing calendar permission connects nothing", async () => {
  const s = setup();
  assert.match((await connect(s, "yair@pear.test", { cookie: "" })).to, /google=expired/);
  assert.match((await connect(s, "yair@pear.test", { cookie: "pear_google=other" })).to, /google=expired/);
  assert.match((await connect(s, "yair@pear.test", { query: { error: "access_denied" } })).to, /google=denied/);
  assert.match((await connect(setup({ scope: "openid email" }), "yair@pear.test")).to, /google=no_permission/);
  assert.deepEqual(s.store.t.google_accounts, {});
});

test("Google: disconnecting removes only my account and cancels it at Google", async () => {
  const s = setup();
  for (const email of ["yair@pear.test", "itai@pear.test"]) s.store.t.google_accounts[email] = { email, google_email: email, refresh_token: seal("RT-" + email, "gsec") };
  const r = await s.call("googleDisconnect", "yair@pear.test");
  assert.equal(r.body.google.connected, false);
  assert.deepEqual(Object.keys(s.store.t.google_accounts), ["itai@pear.test"]);
  assert.deepEqual(s.calls.map((c) => c[0]), ["https://oauth2.googleapis.com/revoke"]);
  assert.match(s.calls[0][1], /RT-yair/);
});

test("Google: meetings live in a PEAR calendar of ours; it is kept on reconnecting and made again if it was deleted", async () => {
  let deleted = false, made = 0;
  const s = setup({ google: (method, url) => method === "POST" && /calendars$/.test(url) ? [200, { id: "cal-" + ++made }] : deleted && url.includes("cal-1") ? [404] : [200, { id: "e" }] }), me = "yair@pear.test";
  const r = await s.call("googleConnect", me);
  assert.equal(new URL(r.body.url).searchParams.get("scope"), "openid email https://www.googleapis.com/auth/calendar.app.created");
  const kept = () => unpack(s.store.t.google_accounts[me].refresh_token, "gsec");
  await connect(s, me); await connect(s, me);
  assert.deepEqual([made, kept()], [1, { token: "RT", calendar: "cal-1" }]);
  const auth = await s.google.accessToken(me); deleted = true;
  assert.equal(await s.google.deleteEvent(auth, "x"), false);
  await s.google.insertEvent(auth, { id: "x" });
  assert.deepEqual([made, kept().calendar, s.calls.at(-1)[0].includes("/calendars/cal-2/events")], [2, "cal-2", true]);
});

test("Google: an account connected before the PEAR calendar keeps using its main calendar", async () => {
  const s = setup(), me = "yair@pear.test";
  s.store.t.google_accounts[me] = { email: me, google_email: "private@gmail.com", refresh_token: seal("OLD", "gsec") };
  await s.google.insertEvent(await s.google.accessToken(me), { id: "x" });
  assert.match(s.calls.at(-1)[0], /calendars\/primary\/events/);
  assert.equal((await connect(s, me)).to, "/?google=connected#profile");
  assert.deepEqual(unpack(s.store.t.google_accounts[me].refresh_token, "gsec"), { token: "RT", calendar: "cal-1@group" });
});
