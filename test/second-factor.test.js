import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import { createSecondFactor, passkeyHost, COOKIE } from "../lib/second-factor.js";

const HOST = "admin.pear-ai.io", YAIR = "yair@pear.test", ITAI = "itai@pear.test";
const b64 = (v) => Buffer.from(v).toString("base64url"), sha = (v) => crypto.createHash("sha256").update(v).digest();
const jwt = (sid) => `h.${b64(JSON.stringify({ session_id: sid }))}.s`;

/* A phone in software: one P-256 key, and flags the test may weaken. */
function phone() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const j = publicKey.export({ format: "jwk" }), id = crypto.randomBytes(16);
  const cose = isoCBOR.encode(new Map([[1, 2], [3, -7], [-1, 1], [-2, new Uint8Array(Buffer.from(j.x, "base64url"))], [-3, new Uint8Array(Buffer.from(j.y, "base64url"))]]));
  const client = (type, challenge, origin) => Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  return { id: b64(id),
    make(o, { origin = `https://${HOST}`, rp = HOST, flags = 0x45 } = {}) {
      const data = Buffer.concat([sha(rp), Buffer.from([flags, 0, 0, 0, 0]), Buffer.alloc(16), Buffer.from([0, id.length]), id, Buffer.from(cose)]);
      return { id: b64(id), rawId: b64(id), type: "public-key", clientExtensionResults: {}, response: { clientDataJSON: b64(client("webauthn.create", o.challenge, origin)), transports: ["internal"],
        attestationObject: b64(isoCBOR.encode(new Map([["fmt", "none"], ["attStmt", new Map()], ["authData", new Uint8Array(data)]]))) } };
    },
    sign(o, { origin = `https://${HOST}`, rp = HOST, flags = 0x05 } = {}) {
      const data = Buffer.concat([sha(rp), Buffer.from([flags, 0, 0, 0, 0])]), c = client("webauthn.get", o.challenge, origin);
      return { id: b64(id), rawId: b64(id), type: "public-key", clientExtensionResults: {}, response: { clientDataJSON: b64(c), authenticatorData: b64(data), signature: b64(crypto.sign("sha256", Buffer.concat([data, sha(c)]), privateKey)) } };
    } };
}
function world() {
  const users = { [YAIR]: { id: "u-yair", email: YAIR, app_metadata: { provider: "email" } }, [ITAI]: { id: "u-itai", email: ITAI, app_metadata: {} } };
  const w = { t: Date.parse("2026-12-31T08:00:00Z"), mails: [], entered: [], users };
  const admin = {
    async updateUserById(id, { app_metadata }) { const u = Object.values(users).find((x) => x.id === id); u.app_metadata = Object.fromEntries(Object.entries({ ...u.app_metadata, ...app_metadata }).filter(([, v]) => v !== null)); return {}; },
    async listUsers() { return { data: { users: Object.values(users) } }; },
  };
  const f = w.f = createSecondFactor({ getAuth: () => ({ auth: { admin } }), secret: "service-key", adminEmails: [YAIR, ITAI], others: async () => ["mate@pear.test"], onEnter: async (req, how) => { w.entered.push([req.adminEmail, how?.newDevice === true]); if (w.enterFails) throw new Error("down"); }, now: () => w.t, onVercel: true, log: { error() {}, warn() {} },
    async sendMail(to, subject, lines) { if (w.mailDown) throw new Error("down"); w.mails.push({ to, code: lines.find((l) => l.code)?.code }); } });
  w.me = (email = YAIR, sid = "s1", host = HOST) => {
    const m = { cookie: "", sid,
      req: (body = {}) => ({ headers: { host, cookie: m.cookie }, body, adminUser: structuredClone(users[email]), adminToken: jwt(sid), adminEmail: email, storeScope: null }),
      proven: () => f.proven({ headers: { host, cookie: m.cookie } }, structuredClone(users[email]), jwt(sid)),
      async go(name, body, person) {
        const res = { code: 200, set() {}, append(_, v) { m.cookie = v.split(";")[0]; m.raw = v; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; } };
        await f[name]({ ...m.req(body), ...(person && { person, storeScope: person.store }) }, res); return { code: res.code, ...res.body };
      } };
    return m;
  };
  w.join = async (m, p) => { await m.go("sendCode"); const { options } = await m.go("enrollOptions", { code: w.mails.at(-1).code }); return m.go("enroll", { response: p.make(options), name: "iPhone" }); };
  return w;
}

test("a password alone proves nothing; mail code and face together do", async () => {
  const w = world(), m = w.me(), p = phone();
  assert.equal(m.proven(), false);
  assert.equal((await m.go("enrollOptions", { code: "" })).code, 400);               // no code was asked for
  assert.equal((await m.go("options")).code, 409);
  assert.equal((await w.join(m, p)).ok, true);
  assert.equal(m.proven(), true);
  assert.match(m.raw, /^__Host-.*Path=\/;.*HttpOnly; Secure; SameSite=Strict$/);
  assert.deepEqual(w.mails.map((x) => x.to), [YAIR, YAIR]);                          // the code, then "a device was registered"
  assert.equal(w.users[YAIR].app_metadata.provider, "email");
});

test("the proof is one person's, one session's, one host's, one day's, and dies with its device", async () => {
  const w = world(), m = w.me(), p = phone(); await w.join(m, p);
  for (const other of [w.me(ITAI), w.me(YAIR, "s2"), w.me(YAIR, "s1", "pear-admin-git-x-pear2.vercel.app"), w.me(YAIR, "s1", "evil.example")]) { other.cookie = m.cookie; assert.equal(other.proven(), false); }
  const good = m.cookie, [body, sig] = good.slice(COOKIE.length + 1).split(".");
  const longer = b64(JSON.stringify({ ...JSON.parse(Buffer.from(body, "base64url")), at: w.t + 500 }));
  for (const bad of [`${COOKIE}=${longer}.${sig}`, `${COOKIE}=${body}.`, `${COOKIE}=${body}`, `x=${body}.${sig}`, ""]) { m.cookie = bad; assert.equal(m.proven(), false, bad); }
  m.cookie = good; w.t += 24 * 3600_000 - 1; assert.equal(m.proven(), true); w.t += 1; assert.equal(m.proven(), false);
  w.t -= 3600_000; assert.equal(m.proven(), true); w.users[YAIR].app_metadata.passkeys = []; assert.equal(m.proven(), false);
});

test("a later sign-in: the right device passes, everything else is refused", async () => {
  const w = world(), p = phone(); await w.join(w.me(), p);
  const m = w.me(YAIR, "s2"), stranger = phone();
  const tryIt = async (make) => { const { options } = await m.go("options"); return m.go("verify", { response: make(options) }); };
  assert.equal((await m.go("sendCode")).code, 409);                                  // mail no longer opens the door
  assert.equal((await m.go("enrollOptions", { code: "00000000" })).code, 403);
  assert.equal((await tryIt((o) => stranger.sign(o))).code, 400);
  assert.equal((await tryIt((o) => ({ ...stranger.sign(o), id: p.id, rawId: p.id }))).code, 400);
  assert.equal((await tryIt((o) => p.sign(o, { origin: "https://admin-pear.evil" }))).code, 400);
  assert.equal((await tryIt((o) => p.sign(o, { rp: "evil" }))).code, 400);
  assert.equal((await tryIt((o) => p.sign(o, { flags: 0x01 }))).code, 400);           // touched, but nobody checked whose finger
  assert.equal((await tryIt(() => p.sign({ challenge: "b2xk" }))).code, 400);
  assert.equal(m.proven(), false);
  const { options } = await m.go("options"), once = p.sign(options);
  assert.equal((await m.go("verify", { response: once })).ok, true); assert.equal(m.proven(), true);
  m.cookie = ""; assert.equal((await m.go("verify", { response: once })).code, 400); assert.equal(m.proven(), false);
  const late = await m.go("options"); w.t += 5 * 60_000; assert.equal((await m.go("verify", { response: p.sign(late.options) })).code, 400);
  const mine = await m.go("options"); assert.equal((await w.me(YAIR, "s3").go("verify", { response: p.sign(mine.options) })).code, 400);   // another session's step
});

test("the mailed code: five tries, ten minutes, never readable by its session", async () => {
  const w = world(), m = w.me(); await m.go("sendCode");
  const { code } = w.mails[0]; assert.match(code, /^\d{8}$/);
  assert.ok(!JSON.stringify(w.users).includes(code));
  assert.equal((await m.go("sendCode")).code, 429);
  assert.equal((await w.me(YAIR, "s2").go("enrollOptions", { code })).code, 400);
  const wrong = code === "11111111" ? "22222222" : "11111111";
  for (let i = 0; i < 5; i++) assert.equal((await m.go("enrollOptions", { code: wrong })).error, "wrong_code");
  assert.equal((await m.go("enrollOptions", { code })).error, "tries");
  w.t += 61_000; await m.go("sendCode"); w.t += 10 * 60_000; assert.equal((await m.go("enrollOptions", { code: w.mails.at(-1).code })).error, "expired");
  w.t += 61_000; w.mailDown = true; assert.equal((await m.go("sendCode")).code, 502); w.mailDown = false; assert.equal((await m.go("sendCode")).ok, true);
});

test("changing devices needs a check from the last five minutes; the last one stays; a colleague can reset", async () => {
  const w = world(), m = w.me(), p = phone(), q = phone(); await w.join(m, p);
  assert.equal((await m.go("remove", { id: p.id })).error, "last");
  w.t += 5 * 60_000 + 1; assert.equal((await m.go("enrollOptions")).error, "fresh_needed"); assert.equal((await m.go("reset", { email: ITAI })).error, "fresh_needed");
  const c = await m.go("options"); await m.go("verify", { response: p.sign(c.options) });
  const e = await m.go("enrollOptions"); assert.equal((await m.go("enroll", { response: q.make(e.options), name: "Mac\n<b>" })).ok, true);
  assert.deepEqual((await m.go("devices")).devices.map((d) => [d.name, d.current]), [["iPhone", false], ["Mac <b>", true]]);
  assert.equal((await m.go("remove", { id: p.id })).ok, true); assert.equal(w.users[YAIR].app_metadata.passkeys.length, 1);
  const i = w.me(ITAI); await w.join(i, phone()); assert.equal(i.proven(), true);
  for (const email of [YAIR, "x@y.z"]) assert.equal((await m.go("reset", { email })).code, 400);
  assert.equal((await m.go("reset", { email: ITAI })).ok, true); assert.equal(i.proven(), false); assert.equal((await i.go("state")).registered, false);
});

test("unknown hosts, no session and a server with no key are refused", async () => {
  const w = world();
  for (const s of ["state", "options", "verify", "sendCode", "enrollOptions", "enroll", "devices", "remove", "reset"]) {
    assert.equal((await w.me(YAIR, "s1", "evil.example").go(s)).code, 400, s); assert.equal((await w.me(YAIR, "").go(s)).code, 401, s);
  }
  assert.equal((await w.me().go("devices")).error, "second_factor");
  assert.equal(passkeyHost({ headers: { host: "localhost:3000" } }, true), null);
  assert.equal(passkeyHost({ headers: { host: "pear-admin-x-pear2.vercel.app.evil.io" } }, true), null);
  assert.equal(createSecondFactor({ secret: "" }).proven({ headers: { host: HOST, cookie: `${COOKIE}=a.b` } }, { id: "u" }, jwt("s")), false);
});

test("a teammate or a brand's person uses the same check, and can reset nobody", async () => {
  const w = world(), fox = { kind: "brand", store: "FOX" }, m = w.me(), p = phone();
  await m.go("sendCode", {}, fox);
  const { options } = await m.go("enrollOptions", { code: w.mails.at(-1).code }, fox);
  assert.equal((await m.go("enroll", { response: p.make(options), name: "x" }, fox)).code, 200);
  assert.deepEqual((await m.go("devices", {}, fox)).others, []);
  assert.equal((await m.go("reset", { email: ITAI }, fox)).code, 400);
  assert.deepEqual((await m.go("devices")).others, [ITAI, "mate@pear.test"]);
});

test("a sign-in is told once, not on every repeated check, and a failure there never blocks", async () => {
  const w = world(), m = w.me(), p = phone();
  await w.join(m, p); assert.deepEqual(w.entered, [[YAIR, true]]);
  const check = async (who) => { const { options } = await who.go("options"); return (await who.go("verify", { response: p.sign(options) })).code; };
  assert.equal(await check(m), 200); assert.equal(w.entered.length, 1);
  w.enterFails = true;
  const later = w.me(YAIR, "s2"); assert.equal(await check(later), 200);
  assert.deepEqual([w.entered.length, w.entered[1], later.proven()], [2, [YAIR, false], true]);
});

test("a key opens only with a passkey check of its own: not on the sign-in, not twice on one answer", async () => {
  const w = world(), m = w.me(), p = phone(); await w.join(m, p);
  const open = async (who, body) => {
    let on = 0; const res = { code: 200, set() {}, append() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; } };
    await w.f.confirm(who.req(body), res, () => { on += 1; }); return on ? "open" : res.code;
  };
  assert.equal(await open(m, {}), 400);                                              // signed in a second ago, and still not enough
  const { options } = await m.go("options"), response = p.sign(options);
  assert.equal(await open(m, { response }), "open");
  assert.equal(await open(m, { response }), 400);
  const other = phone(), { options: o2 } = await m.go("options");
  assert.equal(await open(m, { response: other.sign(o2) }), 400);                    // someone else's device
  assert.equal(await open(m, { response: p.sign(o2, { flags: 0x01 }) }), 400);       // present, but no face or fingerprint
  const noCookie = w.me(YAIR, "s1"), { options: o3 } = await noCookie.go("options");
  assert.equal(await open(noCookie, { response: p.sign(o3) }), 403);
});
