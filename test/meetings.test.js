import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanMeeting, cleanNotes, createMeetingHandlers, eventFor, fromLocal, icsFor, mailFor, siteFacts, toLocal, writeInvite } from "../lib/meetings.js";
import { PREP, readSite, writePrep } from "../lib/prep.js";
import { createGoogle, GoogleError, readState, seal, signState, unseal } from "../lib/google.js";

const NOW = Date.parse("2026-12-30T12:00:00Z"), silent = { log() {}, error() {} };
const form = { brand_name: "FOX", site_domain: "https://www.fox.co.il/a", contact_name: "Dana", contact_email: "Dana@fox.co.il",
  date: "2027-01-05", time: "10:30", duration_min: 30, lang: "he", subject: "PEAR x FOX", invite_text: "שלום" };

test("Israeli wall time, winter and summer; the skipped hour does not exist", () => {
  assert.equal(new Date(fromLocal("2027-01-05", "10:30")).toISOString(), "2027-01-05T08:30:00.000Z");
  assert.equal(new Date(fromLocal("2027-07-05", "10:30")).toISOString(), "2027-07-05T07:30:00.000Z");
  assert.equal(fromLocal("2027-03-26", "02:30"), null);
  assert.equal(fromLocal("2027-02-30", "10:00"), null);
  assert.deepEqual(toLocal(Date.parse("2027-07-05T07:30:00Z")), { date: "2027-07-05", time: "10:30" });
});

test("a meeting is checked before it is stored, and never holds a brand key", () => {
  const m = cleanMeeting(form, NOW);
  assert.deepEqual([m.site_domain, m.contact_email, m.starts_at], ["fox.co.il", "dana@fox.co.il", "2027-01-05T08:30:00.000Z"]);
  for (const bad of [{ contact_email: "a@b" }, { contact_email: "a@b.co, c@d.co" }, { date: "2026-01-01" }, { duration_min: 5 }, { invite_text: "" },
    { invite_text: "key pk_live_12345678" }, { brand_name: "" }]) assert.throws(() => cleanMeeting({ ...form, ...bad }, NOW), JSON.stringify(bad));
});

test("the event: Israeli time zone, a Meet link, a fixed id, and nobody Google could write to", () => {
  const e = eventFor({ ...cleanMeeting(form, NOW), id: "10FC3fff-37b4-4206-89d5-b48b3a19522a" });
  assert.equal(e.id, "10fc3fff37b4420689d5b48b3a19522a");
  assert.deepEqual([e.start, e.end], [{ dateTime: "2027-01-05T10:30:00", timeZone: "Asia/Jerusalem" }, { dateTime: "2027-01-05T11:00:00", timeZone: "Asia/Jerusalem" }]);
  assert.equal(e.attendees, undefined);
  assert.equal(e.conferenceData.createRequest.conferenceSolutionKey.type, "hangoutsMeet");
});

test("the mail: from PEAR, Itai in copy, the extra address hidden, a valid .ics", () => {
  const m = { ...cleanMeeting({ ...form, extra_email: "Private@gmail.com", contact_name: 'Dana "D" <b>', invite_text: "שלום, " + "א".repeat(200) + "\n<b>;" }, NOW), id: "10fc3fff-37b4-4206-89d5-b48b3a19522a", created_at: new Date(NOW).toISOString() };
  const mail = mailFor(m, "https://meet.google.com/abc");
  assert.deepEqual([mail.from, mail.reply_to, mail.to, mail.cc, mail.bcc], ["Yair, PEAR <yair@pear-ai.io>", "yair@pear-ai.io", ["dana@fox.co.il"], ["itai@pear-ai.io"], ["private@gmail.com"]]);
  assert.match(mail.text, /10:30 \(שעון ישראל\)[\s\S]*meet\.google\.com\/abc/);
  assert.match(mail.html, /&lt;b&gt;/);
  const ics = icsFor(m, "https://meet.google.com/abc");
  assert.equal(Buffer.from(mail.attachments[0].content, "base64").toString(), ics);
  assert.doesNotMatch(mail.text + mail.html + ics, /private@gmail/);
  assert.ok(ics.split("\r\n").every((l) => Buffer.byteLength(l) <= 75));
  const flat = ics.replace(/\r\n /g, "");
  for (const want of ["METHOD:REQUEST", "DTSTART:20270105T083000Z", "DTEND:20270105T090000Z", "mailto:dana@fox.co.il", "mailto:itai@pear-ai.io", "ORGANIZER", "\\n<b>\\;"]) assert.ok(flat.includes(want), want);
});

test("the invite prompt carries the site's words and no address; a failure falls back to the template", async () => {
  const client = { brand_name: "FOX", contact_name: "Dana", site_domain: "fox.co.il", lang: "he", contact_email: "dana@fox.co.il" };
  let sent;
  const io = (answer) => ({ apiKey: "k", log: silent, lookup: async () => [{ address: "93.184.216.34", family: 4 }], fetchImpl: async (u, o) => {
    if (!String(u).includes("generativelanguage")) return new Response("<title>FOX &amp; Co</title><meta content='Basics' name='description'>", { headers: { "content-type": "text/html" } });
    sent = o; return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] } }] }));
  } });
  assert.deepEqual(await writeInvite(client, io({ subject: "S", text: "T" })), { subject: "S", text: "T", source: "ai" });
  assert.match(sent.body, /FOX & Co\\\\nBasics/);
  assert.doesNotMatch(sent.body, /dana@/);
  assert.equal((await writeInvite(client, io({ subject: "S", text: "pk_live_12345678" }))).source, "template");
  assert.equal((await writeInvite(client, { log: silent })).why, "unconfigured");
  assert.equal(siteFacts("<p>nothing</p>"), "");

  let asked;
  const gateway = (res) => ({ gatewayToken: "oidc", log: silent, lookup: io().lookup, fetchImpl: async (u, o) => {
    if (!String(u).startsWith("https://ai-gateway.vercel.sh/")) return new Response("");
    asked = o; return res;
  } });
  const answer = new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ subject: "S", text: "T" }) } }] }));
  assert.deepEqual(await writeInvite(client, gateway(answer)), { subject: "S", text: "T", source: "ai" });
  assert.equal(asked.headers.Authorization, "Bearer oidc");
  const poor = await writeInvite(client, gateway(new Response("{}", { status: 402 })));
  assert.deepEqual([poor.source, poor.why], ["template", "credit"]);
});

test("the refresh token is unreadable without the secret; the OAuth state is signed and expires", () => {
  const s = seal("token", "secret");
  assert.equal(unseal(s, "secret"), "token");
  assert.throws(() => unseal(s, "other"));
  const state = signState("a@b.co", "secret", NOW, "n1");
  assert.deepEqual(readState(state, "secret", NOW), { email: "a@b.co", nonce: "n1" });
  assert.equal(readState(state, "secret", NOW + 11 * 60_000), null);
  assert.equal(readState(state, "other", NOW), null);
  assert.equal(readState("x", "secret", NOW), null);
});

/* One row, and the three filters `send` uses. */
function fakeDb(row) {
  return { from: () => {
    let patch, tests = [];
    const q = { update: (p) => (patch = p, q), select: () => q, eq: (k, v) => (tests.push((r) => r[k] === v), q), lt: (k, v) => (tests.push((r) => r[k] < v), q),
      then: (ok) => { const hit = tests.every((t) => t(row)); if (hit) Object.assign(row, patch); return Promise.resolve({ data: hit ? [{ ...row }] : [], error: null }).then(ok); } };
    return q;
  } };
}
const press = async (row, google, resend = () => ({ status: 200 })) => {
  const mails = [];
  const h = createMeetingHandlers({ getClient: () => fakeDb(row), google: { accessToken: async () => "t", ...google }, now: () => NOW, log: silent, env: { RESEND_API_KEY: "k" }, wait: async () => {},
    fetchImpl: async (u, o) => { assert.match(u, /api\.resend\.com/); mails.push(o.headers["Idempotency-Key"]); const r = resend(); return new Response(JSON.stringify(r), r); } });
  let status = 200;
  await h.send({ params: { id: row.id }, adminEmail: "a" }, { set() {}, status(c) { status = c; return this; }, json() {} });
  return { status, mails };
};
const stored = () => ({ ...cleanMeeting(form, NOW), id: "10fc3fff-37b4-4206-89d5-b48b3a19522a", status: "draft", created_at: new Date(NOW).toISOString(), updated_at: new Date(NOW).toISOString() });
const never = async () => assert.fail("must not be called");

test("send: one event, one mail; a second press is refused", async () => {
  const row = stored();
  /* The Meet room is not ready in Google's first answer. */
  const google = { insertEvent: async (_t, e) => e, getEvent: async () => ({ hangoutLink: "https://m" }) };
  const r = await press(row, google);
  assert.deepEqual([r.status, r.mails.length, row.status, row.meet_link], [200, 1, "sent", "https://m"]);
  assert.deepEqual(await press(row, { insertEvent: never }), { status: 409, mails: [] });
});

test("send: a mail that failed is retried on the same event with the same key", async () => {
  const row = stored();
  const event = { ...eventFor(row), start: { dateTime: row.starts_at }, end: { dateTime: "2027-01-05T09:00:00Z" }, hangoutLink: "https://m" };
  const first = await press(row, { insertEvent: async () => event }, () => ({ status: 500 }));
  assert.deepEqual([first.status, row.status], [502, "failed"]);
  const again = await press(row, { insertEvent: async () => { throw new GoogleError("dup", 409); }, getEvent: async () => event, patchEvent: never });
  assert.deepEqual([again.status, again.mails], [200, first.mails]);
});

test("send: no mail without an event, and a refusal of ours leaves a draft", async () => {
  const row = stored();
  assert.deepEqual(await press(row, { insertEvent: async () => { throw new GoogleError("no", 403); } }), { status: 502, mails: [] });
  const past = { ...stored(), starts_at: "2026-12-01T08:00:00.000Z" };
  assert.deepEqual(await press(past, { insertEvent: never }), { status: 502, mails: [] });
  assert.equal(past.status, "draft");
});

test("send: the sender's own calendar; a retry by someone else returns to the calendar that may hold the event", async () => {
  const row = stored(), asked = [];
  const accessToken = async (who) => { asked.push(who); return "t"; };
  await press(row, { accessToken, insertEvent: async () => { throw new Error("socket hang up"); } });
  assert.deepEqual([asked, row.calendar_of], [["a"], "a"]);
  row.calendar_of = "b"; await press(row, { accessToken, insertEvent: async (_t, e) => ({ ...e, hangoutLink: "https://m" }) });
  assert.deepEqual([asked, row.status], [["a", "b"], "sent"]);
  const refused = stored();
  await press(refused, { insertEvent: async () => { throw new GoogleError("no", 403); } });
  assert.equal(refused.calendar_of, null);
});

test("our notes stay ours: not in the mail, the .ics, the event or the invite prompt", async () => {
  const secret = "רק-אצלנו", m = { ...cleanMeeting({ ...form, purpose: secret, highlights: secret }, NOW), id: "10fc3fff-37b4-4206-89d5-b48b3a19522a", created_at: new Date(NOW).toISOString(),
    notes: secret, prep: { ask: secret } };
  assert.equal(m.purpose, secret);
  const mail = mailFor(m, "https://meet.google.com/abc");
  assert.doesNotMatch(JSON.stringify(mail) + icsFor(m, "x") + JSON.stringify(eventFor(m)), new RegExp(secret));
  let sent = "";
  await writeInvite({ ...m, site_domain: null }, { gatewayToken: "t", log: silent, fetchImpl: async (u, o) => { sent += o.body; return new Response("{}", { status: 500 }); } });
  assert.ok(sent && !sent.includes(secret));
});

test("notes: only the fields that were sent, no brand key, a cap", () => {
  assert.deepEqual(cleanNotes({ notes: " a\r\nb ", purpose: "" }), { notes: "a\nb", purpose: null });
  assert.deepEqual(Object.keys(cleanNotes({ prep: { ask: "x", evil: 1 } }).prep), PREP);
  assert.throws(() => cleanNotes({ notes: "pk_live_12345678" }));
  assert.throws(() => cleanNotes({ prep: { ask: "pk_live_12345678" } }));
  assert.throws(() => cleanNotes({ purpose: "x".repeat(1001) }));
});

const pages = {
  "https://shop.co.il/": `<title>Shop</title><meta name="description" content="בגדי נשים"><script src="https://cdn.shopify.com/x.js"></script><script>var pk_live_12345678</script>
    <a href="https://elsewhere.com/returns">returns</a><a href="/pages/%D7%98%D7%91%D7%9C%D7%AA-%D7%9E%D7%99%D7%93%D7%95%D7%AA">עזרה</a><a href="/policies/x"><b>החזרות והחלפות</b></a>`,
  "https://shop.co.il/pages/%D7%98%D7%91%D7%9C%D7%AA-%D7%9E%D7%99%D7%93%D7%95%D7%AA": "<p>טבלת מידות S M L</p><script src='https://app.kiwisizing.com/a.js'></script>",
  "https://shop.co.il/policies/x": "<p>אפשר להחזיר תוך 14 ימים pk_live_12345678</p>",
};
const web = (model) => ({ log: silent, now: () => NOW, lookup: async () => [{ address: "93.184.216.34", family: 4 }], fetchImpl: async (u, o) => {
  if (String(u).startsWith("https://ai-gateway")) return model(o);
  assert.ok(pages[u], "unexpected fetch " + u); return new Response(pages[u]);
} });

test("preparation: platform, size tool, size guide and returns come from the store's own pages", async () => {
  const site = await readSite("shop.co.il", web());
  assert.deepEqual([site.platform, site.size_tool, site.about], ["Shopify", "Kiwi Sizing", "Shop\nבגדי נשים"]);
  assert.match(site.size_guide, /S M L/); assert.match(site.returns, /14 ימים/);
  assert.doesNotMatch(JSON.stringify(site), /pk_|elsewhere/);
});

test("preparation: the model's words, the code's platform; without a model or a site there is still a list", async () => {
  const m = { brand_name: "Shop", site_domain: "shop.co.il", contact_email: "dana@shop.co.il", notes: "פרטי", meeting_type: "דמו" };
  let asked = "";
  const good = await writePrep(m, { ...web((o) => { asked = o.body; return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ sells: "a", sizing: "b", talking: "c", bring: "d", ask: "e" }) } }] })); }), gatewayToken: "t" });
  assert.deepEqual([good.source, good.talking, good.site], ["ai", "c", true]);
  assert.match(good.platform, /Shopify/);
  assert.doesNotMatch(asked, /dana@|פרטי|pk_live/);
  const poor = await writePrep(m, { ...web(() => new Response("{}", { status: 402 })), gatewayToken: "t" });
  assert.deepEqual([poor.source, poor.why], ["template", "credit"]);
  const blind = await writePrep({ ...m, site_domain: null }, web());
  assert.equal(blind.site, false);
  assert.ok(PREP.every((k) => blind[k]));
});

test("delete: the calendar event goes first; when Google fails the meeting stays, unless it is dropped here only", async () => {
  const del = async (row, google, { body = {}, person, me = "a" } = {}) => {
    let gone = false, status = 200;
    const from = () => { let drop = false; const tests = [];
      const q = { select: () => q, delete: () => (drop = true, q), eq: (k, v) => (tests.push(() => row[k] === v), q),
        then: (ok) => { const hit = !gone && tests.every((t) => t()); if (hit && drop) gone = true; return Promise.resolve({ data: hit ? [{ ...row }] : [], error: null }).then(ok); } };
      return q; };
    const h = createMeetingHandlers({ getClient: () => ({ from }), google: { accessToken: async (who) => who, ...google }, now: () => NOW, log: silent, env: {} });
    await h.remove({ params: { id: row.id }, adminEmail: me, person, body }, { set() {}, status(c) { status = c; return this; }, json() {} });
    return [status, gone];
  };
  const sent = { ...stored(), status: "sent", calendar_of: "b", created_by: "b" }, asked = [];
  assert.deepEqual(await del(sent, { deleteEvent: async (...a) => asked.push(a) }), [200, true]);
  assert.deepEqual(asked, [["b", "10fc3fff37b4420689d5b48b3a19522a"]]);
  const down = { deleteEvent: async () => { throw new GoogleError("no", 500); } };
  assert.deepEqual(await del(sent, down), [502, false]);
  const elsewhere = { deleteEvent: async () => false };                    // it was made in the main calendar
  assert.deepEqual(await del({ ...sent, event_link: "https://c" }, elsewhere), [502, false]);
  assert.deepEqual(await del({ ...sent, event_link: null }, elsewhere), [200, true]);
  assert.deepEqual(await del(sent, { deleteEvent: never }, { body: { keep_event: true } }), [200, true]);
  assert.deepEqual(await del(stored(), { deleteEvent: never }), [200, true]);
  assert.deepEqual(await del({ ...sent, status: "sending" }, { deleteEvent: never }), [409, false]);
  assert.deepEqual(await del(sent, { deleteEvent: never }, { person: { email: "a" } }), [403, false]);
  assert.deepEqual(await del({ ...stored(), created_by: "a" }, {}, { person: { email: "a" } }), [200, true]);
});

test("deleting an event writes to nobody, and one already gone is fine", async () => {
  const T = { token: "t", calendar: "primary" }, calls = [], answer = (status) => createGoogle({ getClient: () => null, env: {}, fetchImpl: async (u, o) => { calls.push([o.method, String(u)]); return new Response(status === 204 ? null : "{}", { status }); } });
  await answer(204).deleteEvent(T, "x"); await answer(410).deleteEvent(T, "x");
  assert.match(calls[0].join(" "), /^DELETE .*\/events\/x\?sendUpdates=none$/);
  await assert.rejects(answer(500).deleteEvent(T, "x"), GoogleError);
});
