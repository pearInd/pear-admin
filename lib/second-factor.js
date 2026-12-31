/* The second check at sign-in: a passkey (face, fingerprint or the device's own lock).

   The password proves nothing alone. requireAdminAuth asks proven() on every
   request of everyone, so a stolen or guessed password reads no data, whatever page or tool sends it.

   Where things live
   - Passkeys: Supabase Auth app_metadata.passkeys. Only the service role can write it, and
     getUser() returns it fresh on every request, so removing a device takes effect at once.
     Its owner CAN read it (it is also in their token), so nothing in it may be a secret:
     public keys, and an emailed code only as an HMAC under a key the browser never sees.
   - A pending step: app_metadata.passkey_pending. One at a time, short-lived, used once.
   - The proof: an HttpOnly cookie signed here, bound to the person, the Supabase session, the
     host and the passkey that earned it.

   The first passkey on a host needs a code from the admin's mailbox, or whoever stole the
   password would simply register their own face. Once there is one, only a passkey adds more. */
import crypto from "node:crypto";
import {
  generateRegistrationOptions, verifyRegistrationResponse,
  generateAuthenticationOptions, verifyAuthenticationResponse,
} from "@simplewebauthn/server";

export const COOKIE = "__Host-pear_admin_2f";
const PROOF_MS = 24 * 3600_000, FRESH_MS = 5 * 60_000, STEP_MS = 5 * 60_000, CODE_MS = 10 * 60_000;
const GO_ON = Symbol("the route itself answers");
const RESEND_MS = 60_000, MAX_TRIES = 5, MAX_KEYS = 8;

/* A passkey belongs to one host. Naming the hosts keeps a forged Host header from choosing one. */
export function passkeyHost(req, onVercel = Boolean(process.env.VERCEL)) {
  const host = String(req.headers.host || "").toLowerCase();
  if (host === "admin.pear-ai.io" || /^pear-admin-[a-z0-9-]+-pear2\.vercel\.app$/.test(host)) return { rpID: host, origin: `https://${host}` };
  if (!onVercel && /^localhost(:\d+)?$/.test(host)) return { rpID: "localhost", origin: `http://${host}` };
  return null;
}

const b64 = (v) => Buffer.from(v).toString("base64url");
const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max);
const sessionOf = (token) => { try { return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")).session_id || ""; } catch { return ""; } };
class Refused extends Error { constructor(status, error, message) { super(message); this.status = status; this.error = error; } }

export function createSecondFactor({ getAuth, secret, sendMail, adminEmails = [], others = async () => [], onEnter = async () => {}, onReset = async () => {}, now = Date.now, log = console, onVercel }) {
  const key = secret ? crypto.createHmac("sha256", secret).update("pear-admin second factor v1").digest() : null;
  const mac = (...parts) => crypto.createHmac("sha256", key).update(JSON.stringify(parts)).digest("base64url");
  const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
  const keysOf = (user) => Array.isArray(user?.app_metadata?.passkeys) ? user.app_metadata.passkeys : [];
  const here = (user, host) => keysOf(user).filter((k) => k.rp === host.rpID);

  /* The proof this request carries, or null. `token` has already been verified by getUser(). */
  function proof(req, user, token) {
    const host = passkeyHost(req, onVercel), sid = sessionOf(token);
    if (!key || !host || !sid || !user?.id) return null;
    for (const part of String(req.headers.cookie || "").split(";")) {
      const at = part.indexOf("=");
      if (part.slice(0, at).trim() !== COOKIE) continue;
      const [body, sig] = part.slice(at + 1).trim().split(".");
      if (!body || !sig || !same(sig, mac("proof", body))) continue;
      let p; try { p = JSON.parse(Buffer.from(body, "base64url").toString("utf8")); } catch { continue; }
      if (p.u === user.id && p.s === sid && p.h === host.rpID && p.at <= now() + 1000 && now() - p.at < PROOF_MS
        && here(user, host).some((k) => k.id === p.k)) return p;
    }
    return null;
  }

  function giveProof(req, res, credentialId) {
    const body = b64(JSON.stringify({ u: req.adminUser.id, s: sessionOf(req.adminToken), h: req.pk.rpID, k: credentialId, at: now() }));
    res.append("Set-Cookie", `${COOKIE}=${body}.${mac("proof", body)}; Path=/; Max-Age=${PROOF_MS / 1000}; HttpOnly; Secure; SameSite=Strict`);
  }

  /* app_metadata merges by top-level key, so each write names only what it changes. */
  async function write(userId, patch) {
    const { error } = await getAuth().auth.admin.updateUserById(userId, { app_metadata: patch });
    if (error) throw new Error(`updateUserById: ${error.message}`);
  }
  const pend = (req, step) => write(req.adminUser.id, { passkey_pending: { h: req.pk.rpID, s: sessionOf(req.adminToken), ...step } });
  function pending(req, type) {
    const p = req.adminUser.app_metadata?.passkey_pending;
    if (!p || p.type !== type || p.h !== req.pk.rpID || p.s !== sessionOf(req.adminToken) || !(p.exp > now())) throw new Refused(400, "expired", "הזמן לשלב הזה עבר. מתחילים אותו מחדש.");
    return p;
  }
  function fresh(req) {
    const p = proof(req, req.adminUser, req.adminToken);
    if (!p || now() - p.at > FRESH_MS) throw new Refused(403, "fresh_needed", "צריך לאמת שוב עם פנים או טביעת אצבע.");
    return p;
  }

  /* Runs one step for someone whose PASSWORD session is valid; each step checks the rest. */
  const step = (fn) => async (req, res, next) => {
    res.set("Cache-Control", "no-store");
    try {
      if (!key) throw new Refused(503, "unconfigured", "האימות אינו מוגדר בשרת.");
      req.pk = passkeyHost(req, onVercel);
      if (!req.pk) throw new Refused(400, "wrong_host", "הכניסה לאדמין היא מ-admin.pear-ai.io.");
      if (!sessionOf(req.adminToken)) throw new Refused(401, "unauthorized", "צריך להתחבר מחדש.");
      const out = await fn(req, res);
      if (out === GO_ON) return next();
      res.json({ ok: true, ...out });
    } catch (err) {
      if (err instanceof Refused) return res.status(err.status).json({ ok: false, error: err.error, message: err.message });
      log.error("[second-factor]", err?.message || err);
      res.status(502).json({ ok: false, error: "failed", message: "האימות לא הצליח. אפשר לנסות שוב." });
    }
  };

  const tell = (email, subject, lines) => sendMail(email, subject, lines).catch((e) => log.error("[second-factor] mail:", e?.message));
  /* The owners hear about a sign-in (lib/people.js); that must never be what stops one. */
  const entered = async (req, how) => { try { await onEnter(req, how); } catch (err) { log.error("[second-factor] sign-in mail:", err?.message); } };
  /* Whose devices the caller may clear: an owner, anyone else's; nobody else, none. */
  const resettable = async (req) => req.person ? [] : [...new Set([...adminEmails, ...(await others())])].filter((e) => e !== req.adminEmail);
  const deviceList = (req) => {
    const p = proof(req, req.adminUser, req.adminToken);
    return here(req.adminUser, req.pk).map((k) => ({ id: k.id, name: k.name, created: k.at, current: k.id === p?.k }));
  };

  const state = step(async (req) => {
    const p = proof(req, req.adminUser, req.adminToken);
    return { verified: Boolean(p), until: p ? p.at + PROOF_MS : null, registered: here(req.adminUser, req.pk).length > 0, email: req.adminEmail };
  });

  const options = step(async (req) => {
    const mine = here(req.adminUser, req.pk);
    if (!mine.length) throw new Refused(409, "none", "עוד לא נרשם מכשיר.");
    const o = await generateAuthenticationOptions({ rpID: req.pk.rpID, userVerification: "required", timeout: STEP_MS, allowCredentials: mine.map((k) => ({ id: k.id, transports: k.tr })) });
    await pend(req, { type: "check", c: o.challenge, exp: now() + STEP_MS });
    return { options: o };
  });

  /* The device's answer to options(), checked. Returns the passkey; throws when it is not good. */
  async function answered(req) {
    const p = pending(req, "check"), r = req.body?.response, k = here(req.adminUser, req.pk).find((x) => x.id === r?.id);
    if (!k) throw new Refused(400, "unknown_key", "המכשיר הזה לא רשום.");
    await write(req.adminUser.id, { passkey_pending: null });   // used once, also when it fails
    let out;
    try {
      out = await verifyAuthenticationResponse({
        response: r, expectedChallenge: p.c, expectedOrigin: req.pk.origin, expectedRPID: req.pk.rpID, requireUserVerification: true,
        credential: { id: k.id, publicKey: new Uint8Array(Buffer.from(k.pub, "base64url")), counter: k.n || 0, transports: k.tr },
      });
    } catch (err) { log.warn?.("[second-factor] refused:", err?.message); }
    if (!out?.verified) throw new Refused(400, "refused", "האימות לא התקבל. אפשר לנסות שוב.");
    const n = out.authenticationInfo.newCounter;
    if (n !== (k.n || 0)) await write(req.adminUser.id, { passkeys: keysOf(req.adminUser).map((x) => x === k ? { ...x, n } : x) });
    return k;
  }

  const verify = step(async (req, res) => {
    const k = await answered(req);
    const again = proof(req, req.adminUser, req.adminToken);
    giveProof(req, res, k.id);
    if (!again) await entered(req);
    return { until: now() + PROOF_MS };
  });

  /* In front of one sensitive answer: this very request must carry a new passkey check, however
     recent the sign-in. The check is used up by it, so it opens one thing, once. */
  const confirm = step(async (req) => {
    if (!proof(req, req.adminUser, req.adminToken)) throw new Refused(403, "second_factor", "צריך לאמת עם פנים או טביעת אצבע.");
    await answered(req);
    return GO_ON;
  });

  const sendCode = step(async (req) => {
    if (here(req.adminUser, req.pk).length) throw new Refused(409, "registered", "כבר רשום מכשיר. נכנסים איתו.");
    const old = req.adminUser.app_metadata?.passkey_pending;
    if (old?.type === "code" && now() - old.at < RESEND_MS) throw new Refused(429, "wait", "קוד נשלח לפני רגע. אפשר לבקש חדש בעוד דקה.");
    const code = String(crypto.randomInt(0, 1e8)).padStart(8, "0");
    await pend(req, { type: "code", m: mac("code", req.adminUser.id, sessionOf(req.adminToken), req.pk.rpID, code), at: now(), exp: now() + CODE_MS, tries: 0 });
    try {
      await sendMail(req.adminEmail, "PEAR Admin: קוד לרישום המכשיר", ["זה הקוד לרישום המכשיר שלך באדמין של PEAR:", { code }, "הקוד תקף ל-10 דקות.", "לא ביקשת קוד? מישהו יודע את הסיסמה שלך. אסור למסור לו את הקוד, וכדאי להחליף סיסמה."]);
    } catch (err) {
      log.error("[second-factor] code mail:", err?.message);
      await write(req.adminUser.id, { passkey_pending: null });
      throw new Refused(502, "mail_failed", "המייל עם הקוד לא נשלח. אפשר לנסות שוב.");
    }
    return { sent: true };
  });

  const enrollOptions = step(async (req) => {
    const mine = here(req.adminUser, req.pk);
    if (keysOf(req.adminUser).length >= MAX_KEYS) throw new Refused(409, "too_many", `אפשר לרשום עד ${MAX_KEYS} מכשירים. צריך להסיר אחד קודם.`);
    if (mine.length) fresh(req);
    else {
      const p = pending(req, "code");
      if (p.tries >= MAX_TRIES) throw new Refused(429, "tries", "יותר מדי ניסיונות. צריך לבקש קוד חדש.");
      const code = String(req.body?.code || "").replace(/\D/g, "");
      if (!same(p.m, mac("code", req.adminUser.id, sessionOf(req.adminToken), req.pk.rpID, code))) {
        await pend(req, { ...p, tries: p.tries + 1 });
        throw new Refused(400, "wrong_code", "הקוד לא נכון.");
      }
    }
    const o = await generateRegistrationOptions({
      rpName: "PEAR Admin", rpID: req.pk.rpID, userName: req.adminEmail, userID: new Uint8Array(Buffer.from(req.adminUser.id)), timeout: STEP_MS, attestationType: "none",
      authenticatorSelection: { residentKey: "preferred", userVerification: "required" }, excludeCredentials: mine.map((k) => ({ id: k.id, transports: k.tr })),
    });
    await pend(req, { type: "enroll", c: o.challenge, exp: now() + STEP_MS, first: !mine.length });
    return { options: o };
  });

  const enroll = step(async (req, res) => {
    const p = pending(req, "enroll"), mine = here(req.adminUser, req.pk);
    if (p.first !== !mine.length) throw new Refused(400, "expired", "הזמן לשלב הזה עבר. מתחילים אותו מחדש.");
    if (mine.length) fresh(req);
    await write(req.adminUser.id, { passkey_pending: null });
    let out;
    try {
      out = await verifyRegistrationResponse({ response: req.body?.response, expectedChallenge: p.c, expectedOrigin: req.pk.origin, expectedRPID: req.pk.rpID, requireUserVerification: true });
    } catch (err) { log.warn?.("[second-factor] refused:", err?.message); }
    if (!out?.verified) throw new Refused(400, "refused", "הרישום לא התקבל. אפשר לנסות שוב.");
    const { credential } = out.registrationInfo, name = clean(req.body?.name, 40) || "מכשיר";
    if (keysOf(req.adminUser).some((k) => k.id === credential.id)) throw new Refused(409, "exists", "המכשיר הזה כבר רשום.");
    const k = { id: credential.id, pub: b64(credential.publicKey), n: credential.counter, tr: (credential.transports || []).slice(0, 6), rp: req.pk.rpID, name, at: now() };
    await write(req.adminUser.id, { passkeys: [...keysOf(req.adminUser), k] });
    giveProof(req, res, k.id);
    if (p.first) await entered(req, { newDevice: true });
    await tell(req.adminEmail, "PEAR Admin: נרשם מכשיר חדש", [`המכשיר "${name}" נרשם לכניסה לאדמין של PEAR (${req.pk.rpID}).`, "לא רשמת אותו? צריך להחליף סיסמה ולהסיר אותו במסך האבטחה."]);
    return { until: now() + PROOF_MS };
  });

  const devices = step(async (req) => {
    if (!proof(req, req.adminUser, req.adminToken)) throw new Refused(403, "second_factor", "צריך לאמת עם פנים או טביעת אצבע.");
    return { devices: deviceList(req), others: await resettable(req) };
  });

  const remove = step(async (req) => {
    fresh(req);
    const mine = here(req.adminUser, req.pk), id = String(req.body?.id || "");
    if (!mine.some((k) => k.id === id)) throw new Refused(404, "not_found", "המכשיר לא נמצא.");
    if (mine.length === 1) throw new Refused(409, "last", "זה המכשיר היחיד. צריך לרשום אחר לפני שמסירים אותו.");
    await write(req.adminUser.id, { passkeys: keysOf(req.adminUser).filter((k) => k.id !== id) });
    return {};
  });

  /* A lost phone: the other admin clears it, and its owner registers again with a mailed code. */
  const reset = step(async (req) => {
    fresh(req);
    const email = String(req.body?.email || "").toLowerCase().trim();
    if (!(await resettable(req)).includes(email)) throw new Refused(400, "invalid", "אי אפשר לאפס את הכתובת הזאת.");
    let found = null;
    for (let page = 1; page <= 10 && !found; page += 1) {
      const { data, error } = await getAuth().auth.admin.listUsers({ page, perPage: 200 });
      if (error) throw new Error(`listUsers: ${error.message}`);
      found = data.users.find((u) => (u.email || "").toLowerCase() === email);
      if (data.users.length < 200) break;
    }
    if (!found) throw new Refused(404, "not_found", "אין משתמש עם הכתובת הזאת.");
    await onReset(email);
    await write(found.id, { passkeys: null, passkey_pending: null });
    await tell(email, "PEAR Admin: המכשירים שלך אופסו", [`${req.adminEmail} איפס את המכשירים שלך באדמין של PEAR.`, "בכניסה הבאה יישלח קוד למייל הזה, ואיתו רושמים מכשיר מחדש."]);
    return {};
  });

  return { proven: (req, user, token) => Boolean(proof(req, user, token)), state, options, verify, confirm, sendCode, enrollOptions, enroll, devices, remove, reset };
}
