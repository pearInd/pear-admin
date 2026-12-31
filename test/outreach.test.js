import { test } from "node:test";
import assert from "node:assert/strict";
import { contactKey, createOutreachHandlers, fetchProductHunt, latestMetrics, localDay, parseInbox, parseIngest, stageOf, summarize } from "../lib/outreach.js";

const NOW = Date.parse("2026-12-30T12:00:00Z"), ago = (d) => new Date(NOW - d * 86_400_000).toISOString();

test("one LinkedIn profile is one contact however its address is written", () => {
  for (const key of ["https://www.linkedin.com/in/Dana-L/?trk=x", "linkedin.com/in/dana-l", "http://il.linkedin.com/in/dana-l/"])
    assert.equal(contactKey({ key }), "linkedin.com/in/dana-l");
  assert.equal(contactKey({ name: "Dana  L", company: "FOX", channel: "Email" }), "email|dana l|fox");
  assert.throws(() => contactKey({}), /key or a name/);
});

test("contacts and events of one person merge; a bad item is refused alone", () => {
  const r = parseIngest({
    contacts: [{ key: "a", name: "A", company: null }, { company: "no name" }, { key: "b", request_sent_at: "yesterday" }],
    events: [{ contact: "A", type: "accepted", at: ago(1) }, { contact: "a", type: "constructor" }],
    metrics: [{ source: "LinkedIn", key: "followers", value: "7", captured_at: ago(0) }, { source: "x", key: "y", value: null }],
  }, NOW);
  assert.deepEqual(r.contacts, [{ contact_key: "a", name: "A", accepted_at: ago(1) }]);
  assert.deepEqual(r.metrics, [{ source: "linkedin", key: "followers", value: 7, captured_at: ago(0) }]);
  assert.deepEqual(r.rejected.map((x) => [x.in, x.index]), [["contacts", 1], ["contacts", 2], ["events", 1], ["metrics", 1]]);
  assert.throws(() => parseIngest({ contacts: {} }, NOW), /must be a list/);
});

test("rates divide by the right people, and days are Israeli days", () => {
  const s = summarize([
    { request_sent_at: ago(3), accepted_at: ago(2), pitch_sent_at: ago(1), replied_at: "2026-12-29T22:30:00Z" },
    { request_sent_at: ago(3) }, { accepted_at: ago(1) }, { channel: "email", pitch_sent_at: ago(40) },
  ], NOW);
  assert.deepEqual([s.requests, s.accepted, s.accept_rate, s.pitches, s.replies, s.reply_rate, s.emails], [2, 2, 50, 2, 1, 50, 1]);
  assert.equal(s.daily.length, 30);
  assert.equal(s.daily.at(-1).day, "2026-12-30");
  assert.equal(s.daily.at(-1).replies, 1);           // 00:30 on the 30th in Israel
  assert.equal(summarize([], NOW).accept_rate, null);
  assert.equal(localDay("2026-12-29T22:30:00Z"), "2026-12-30");
});

test("stage follows the times unless the status says something they cannot", () => {
  assert.equal(stageOf({ status: "requested", accepted_at: ago(1) }), "accepted");
  assert.equal(stageOf({ status: "Won", replied_at: ago(1) }), "won");
  assert.equal(stageOf({}), "new");
});

test("the latest reading, and the one at least a day older", () => {
  const m = (value, d) => ({ source: "linkedin", key: "followers", value, captured_at: ago(d) });
  assert.deepEqual(latestMetrics([m(9, 0), m(8, .5), m(5, 1.1), m(1, 9)]).map((x) => [x.value, x.day_ago]), [[9, 5]]);
});

test("Product Hunt votes survive a schema without dailyRank; no post is null", async () => {
  const answer = (o) => new Response(JSON.stringify(o));
  const fetchImpl = async (_u, o) => /dailyRank/.test(o.body)
    ? answer({ errors: [{ message: "Field 'dailyRank' doesn't exist" }] }) : answer({ data: { post: { votesCount: 5, commentsCount: 2 } } });
  assert.deepEqual(await fetchProductHunt({ token: "t", slug: "pear", fetchImpl }), { votes: 5, comments: 2, rank: null });
  assert.equal(await fetchProductHunt({ token: "t", slug: "x", fetchImpl: async () => answer({ data: { post: null } }) }), null);
});

test("ingest and cron refuse without their secret, and when none is configured", () => {
  const status = (auth, env, headers) => {
    let code = 200;
    createOutreachHandlers({ getClient() {}, env })[auth]({ headers }, { status(c) { code = c; return this; }, json() {} }, () => {});
    return code;
  };
  const env = { OUTREACH_INGEST_SECRET: "s", CRON_SECRET: "c" };
  assert.equal(status("ingestAuth", env, { "x-outreach-secret": "s" }), 200);
  assert.equal(status("ingestAuth", env, { "x-outreach-secret": "S" }), 401);
  assert.equal(status("ingestAuth", {}, {}), 503);
  assert.equal(status("cronAuth", env, { authorization: "Bearer c" }), 200);
  assert.equal(status("cronAuth", {}, { authorization: "Bearer undefined" }), 401);
});

const inbox = {
  contacts: [{ key: "a", name: "A" }], events: [{ contact: "a", type: "accepted", at: ago(1) }, { contact: "a", type: "replied" }],
  metrics: [{ source: "product_hunt", key: "votes", value: 7, captured_at: ago(0) }, { source: "linkedin", key: "followers", value: 3 }],
};

test("reading the inbox again later gives the same rows; an item without a time is refused, not dated today", () => {
  const r = parseInbox(inbox, NOW);
  assert.deepEqual(parseInbox(inbox, NOW + 3_600_000), r);
  assert.deepEqual(r.contacts, [{ contact_key: "a", name: "A", accepted_at: ago(1) }]);
  assert.deepEqual(r.metrics, [{ source: "producthunt", key: "votes", value: 7, captured_at: ago(0) }]);
  assert.deepEqual(r.rejected.map((x) => [x.in, x.index, /updated_at/.test(x.reason)]), [["events", 1, true], ["metrics", 1, true]]);
  const dated = parseInbox({ ...inbox, updated_at: ago(2) }, NOW);
  assert.equal(dated.rejected.length, 0);
  assert.equal(dated.contacts[0].replied_at, ago(2));
  assert.throws(() => parseInbox([], NOW), /must be an object/);
});

test("refresh stores the inbox once per content, keeps the token out of the URL, and survives a store that is down", async () => {
  let item = inbox, down = false, stored = 0; const asked = [];
  const db = { rpc: async () => { stored += 1; return { data: 1 }; }, from: () => ({ upsert: async () => ({ data: null }) }) };
  const h = createOutreachHandlers({ getClient: () => db, now: () => NOW, log: { log() {}, error() {} },
    env: { GLOBAL_CONFIG: "https://global-config.vercel.com/ecfg_x?token=secret" },
    fetchImpl: async (u, o) => { asked.push([u, o.headers.Authorization]); return down ? new Response("", { status: 500 }) : new Response(JSON.stringify(item)); } });
  const refresh = async () => { let out; await h.refresh({}, { set() {}, status() { return this; }, json(b) { out = b; } }); return out; };
  assert.deepEqual([(await refresh()).updated, (await refresh()).updated, stored], [true, false, 1]);
  assert.deepEqual(asked[0], ["https://global-config.vercel.com/ecfg_x/item/outreach_inbox", "Bearer secret"]);
  item = { ...inbox, updated_at: ago(0) };
  assert.equal((await refresh()).updated, true);
  down = true;
  const r = await refresh();
  assert.deepEqual([r.ok, r.inbox.state, stored], [true, "error", 2]);
});

test("a short time zone offset is read, and a misfit is not counted as an open contact", () => {
  for (const at of ["2026-12-23T09:00+02", "2026-12-23T09:00+0200", "2026-12-23T09:00+02:00", "2026-12-23T07:00:00.000Z", "2026-12-23 09:00:00+02"])
    assert.deepEqual(parseInbox({ contacts: [{ key: "a", request_sent_at: at }] }, NOW), { contacts: [{ contact_key: "a", request_sent_at: "2026-12-23T07:00:00.000Z" }], metrics: [], rejected: [] }, at);
  assert.equal(parseInbox({ contacts: [{ key: "a", request_sent_at: "2026-12-23" }] }, NOW).rejected.length, 0);
  assert.equal(stageOf({ status: "not_fit", accepted_at: ago(1) }), "not_fit");
});
