/* =============================================================================
   The personal page: an admin's own details and own Google account
   -----------------------------------------------------------------------------
   Whose page it is comes only from the verified login (req.adminEmail). No route here takes
   an address, so there is no request that could return another admin's page.
   ============================================================================= */
import { InputError, makeHandler, rowsOf } from "./admin-handler.js";
import { defaultName } from "./tasks.js";

const TEXT = { full_name: 80, role: 80, areas: 500, phone: 30, personal_email: 254, city: 60, linkedin: 200, emergency: 120, notes: 5000 };
const LONG = new Set(["areas", "notes"]);
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const realDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(d + "T00:00:00Z").toJSON()?.slice(0, 10) === d;

/** Only the known fields that were sent, checked. An emptied field becomes null. */
export function cleanProfile(b, nowMs) {
  const out = {};
  for (const [k, max] of Object.entries(TEXT)) {
    if (b[k] === undefined) continue;
    const raw = String(b[k] ?? "").replace(/\r\n/g, "\n"), v = (LONG.has(k) ? raw : raw.replace(/\s+/g, " ")).trim();
    if (v.length > max) throw new InputError(`הטקסט ארוך מדי (עד ${max.toLocaleString("en-US")} תווים).`);
    out[k] = v || null;
  }
  if (out.phone && !/^\+?[\d\s().-]{7,}$/.test(out.phone)) throw new InputError("מספר הטלפון אינו תקין.");
  if (out.personal_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.personal_email)) throw new InputError("כתובת המייל אינה תקינה.");
  if (out.linkedin) {
    out.linkedin = "https://" + out.linkedin.replace(/^https?:\/\//i, "");
    if (!/^https:\/\/([a-z]+\.)?linkedin\.com\/\S+$/i.test(out.linkedin)) throw new InputError("צריך קישור לפרופיל ב-LinkedIn.");
  }
  if (b.birthday !== undefined) {
    out.birthday = b.birthday || null;
    if (out.birthday && (!realDay(out.birthday) || out.birthday < "1900" || Date.parse(out.birthday) > nowMs)) throw new InputError("תאריך יום ההולדת אינו תקין.");
  }
  if (b.work_days !== undefined) {
    if (!Array.isArray(b.work_days) || b.work_days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) throw new InputError("ימי העבודה אינם תקינים.");
    out.work_days = [...new Set(b.work_days)].sort();
  }
  for (const k of ["work_from", "work_to"]) if (b[k] !== undefined) {
    out[k] = b[k] || null;
    if (out[k] && !TIME.test(out[k])) throw new InputError("השעה אינה תקינה.");
  }
  if (b.meeting_duration !== undefined) {
    out.meeting_duration = Number(b.meeting_duration) || null;
    if (out.meeting_duration && ![15, 30, 45, 60, 90].includes(out.meeting_duration)) throw new InputError("משך הפגישה אינו תקין.");
  }
  if (b.meeting_lang !== undefined) out.meeting_lang = ["he", "en"].includes(b.meeting_lang) ? b.meeting_lang : null;
  return out;
}

export function createProfileHandlers({ getClient, google, now = Date.now, log = console }) {
  const handler = makeHandler("admin/profile", log, "supabase_setup_v22.sql");
  const table = () => getClient().from("admin_profiles");
  const me = (req) => req.adminEmail.toLowerCase();
  const read = async (email) => rowsOf(await table().select("details").eq("email", email))[0]?.details || {};

  return {
    show: handler(async (req, res) => {
      const [details, status, named] = await Promise.all([read(me(req)), google.status(req), getClient().from("admin_people").select("name").eq("email", me(req)).then(rowsOf)]);
      res.json({ ok: true, email: me(req), name: named[0]?.name || req.person?.name || defaultName(me(req)), details, google: status });
    }),

    save: handler(async (req, res) => {
      const patch = cleanProfile(req.body || {}, now());
      if (!Object.keys(patch).length) throw new InputError("אין מה לשמור.");
      const details = { ...(await read(me(req))), ...patch };
      if (details.work_from && details.work_to && details.work_from >= details.work_to) throw new InputError("שעת הסיום צריכה להיות אחרי שעת ההתחלה.");
      for (const k in details) if (details[k] === null) delete details[k];
      rowsOf(await table().upsert({ email: me(req), details, updated_at: new Date(now()).toISOString() }).select("email"));
      res.json({ ok: true, details });
    }),

    googleConnect: handler(async (req, res) => {
      await google.status(req);                        // a missing table is said before the trip to Google, not after it
      res.json({ ok: true, url: google.connectUrl(req, res) });
    }),
    googleDisconnect: handler(async (req, res) => { await google.disconnect(req); res.json({ ok: true, google: await google.status(req) }); }),

    /* A plain browser navigation coming back from Google, with no admin token: see google.finish. */
    googleCallback: handler(async (req, res) => {
      let result;
      try { result = await google.finish(req, res); }
      catch (err) { log.error("[admin/google] connect:", err?.message); result = err?.missingTable ? "no_table" : "failed"; }
      res.redirect(303, `/?google=${result}#profile`);
    }),
  };
}
