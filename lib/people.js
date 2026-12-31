/* =============================================================================
   People we work with: who may enter the admin besides its owners, and what they see
   -----------------------------------------------------------------------------
   owners   ADMIN_EMAILS, from the environment. They see everything and are the only ones who
            manage this list. Nobody can be made an owner from the screen.
   brand    one brand's own person: only that brand's data, read only.
   team     someone who works with us: only the rooms ticked for them, and in the tasks room
            only tasks that are theirs.
   Access is read from the table on every request, by the VERIFIED email of the token, so a
   change or a removal takes effect at once. Whatever cannot be read is refused.
   ============================================================================= */
import { InputError, makeHandler, rowsOf } from "./admin-handler.js";

export const ROOMS = ["tasks", "meetings", "outreach", "analytics"];
const HOUR = 3600_000, MAX_BLOCKED_MAILS = 10;
const line = (v) => String(v ?? "").replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim();
const mailOf = (v) => line(v).toLowerCase();
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The row to keep, checked. Always the whole person, so no field can be left from an earlier kind. */
export function cleanPerson(b, owners) {
  const email = mailOf(b.email), name = line(b.name), role = line(b.role);
  if (!/^[^\s@,;:<>"]+@[^\s@,;:<>"]+\.[^\s@,;:<>"]+$/.test(email) || email.length > 254) throw new InputError("כתובת המייל אינה תקינה.");
  if (owners.includes(email)) throw new InputError("לכתובת הזאת כבר יש גישה מלאה.");
  if (!name || name.length > 60) throw new InputError("צריך שם של עד 60 תווים.");
  if (role.length > 60) throw new InputError("התפקיד ארוך מדי (עד 60 תווים).");
  if (b.kind !== "brand" && b.kind !== "team") throw new InputError("צריך לבחור אם זה מישהו ממותג או מהצוות.");
  const access = b.kind === "team" ? ROOMS.filter((r) => Array.isArray(b.access) && b.access.includes(r)) : [];
  if (b.kind === "team" && !access.length) throw new InputError("צריך לסמן לפחות עמדה אחת.");
  if (b.kind === "brand" && !UUID.test(b.brand_id || "")) throw new InputError("צריך לבחור מותג.");
  return { email, name, role: role || null, kind: b.kind, brand_id: b.kind === "brand" ? b.brand_id : null, access, active: b.active !== false };
}

/** What the request may open. No req.person means an owner; the auth check sets it for everyone else. */
export const mayOpen = (req, room) => !req.person || (req.person.kind === "team" && req.person.access.includes(room));

export function createPeople({ getClient, owners, sendMail, now = Date.now, log = console }) {
  const handler = makeHandler("admin/people", log, "supabase_setup_v23.sql");
  const table = () => getClient().from("people");
  const signins = () => getClient().from("admin_signins");
  const iso = (t = now()) => new Date(t).toISOString();

  /* null: not on the list. Throws when the list cannot be read; the caller refuses. */
  async function find(email) {
    let row;
    try { [row] = rowsOf(await table().select("*").eq("email", mailOf(email))); }
    catch (err) { if (err.missingTable) return null; throw err; }
    if (!row) return null;
    const person = { email: row.email, name: row.name, kind: row.kind, access: row.kind === "team" ? row.access.filter((r) => ROOMS.includes(r)) : [], store: null, active: row.active === true };
    if (person.active && row.kind === "brand") {
      const [brand] = rowsOf(await getClient().from("brands").select("name,store_name").eq("id", row.brand_id));
      person.store = brand ? brand.store_name || brand.name : null;
      if (!person.store) person.active = false;
    }
    return person;
  }
  const team = async (room) => {
    try { return rowsOf(await table().select("email,name").eq("kind", "team").eq("active", true).contains("access", [room]).order("name")); }
    catch (err) { if (err.missingTable) return []; throw err; }
  };

  /* ── mail to the owners ── */
  const where = (req) => {
    const h = req.headers || {}, ua = String(h["user-agent"] || "");
    const device = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Macintosh/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : "לא ידוע";
    let city = ""; try { city = line(decodeURIComponent(h["x-vercel-ip-city"] || "")).slice(0, 60); } catch { /* not worth a failure */ }
    const place = [city, line(h["x-vercel-ip-country"]).slice(0, 2)].filter(Boolean).join(", ");
    const at = new Date(now()).toLocaleString("he-IL", { timeZone: "Asia/Jerusalem", dateStyle: "long", timeStyle: "short" });
    return `מתי: ${at}. מכשיר: ${device}.${place ? ` מיקום משוער: ${place}.` : ""}`;
  };
  /* Never holds a sign-in back: a failed mail is only logged. */
  const tell = (to, subject, lines) => Promise.all(to.map((e) => sendMail(e, subject, lines).catch((err) => log.error("[people] mail:", err?.message))));
  const note = async (email, result) => { try { rowsOf(await signins().insert({ email, result, at: iso() })); } catch (err) { if (!err.missingTable) log.error("[people] sign-in log:", err?.message); } };

  /* Someone finished both checks. An owner on a known device is the usual case and is not mailed. */
  async function entered(req, { newDevice = false } = {}) {
    const p = req.person, email = req.adminEmail;
    if (!p) return newDevice ? tell(owners.filter((e) => e !== email), "PEAR Admin: מכשיר חדש של מנהל", [`${email} נכנס לאדמין של PEAR ממכשיר חדש.`, where(req), "אם זה לא צפוי, כדאי לדבר איתו, ואפשר לאפס את המכשירים שלו במסך האבטחה."]) : undefined;
    await Promise.all([note(email, "entered"), tell(owners, `PEAR Admin: כניסה של ${p.name}`, [`${p.name} (${email}) נכנס לאדמין של PEAR.`, `הגישה: ${p.kind === "brand" ? `רק הנתונים של ${p.store}` : "רק העמדות שסומנו במסך האנשים"}.`, where(req), "אם זה לא צפוי, אפשר להשהות את הגישה במסך האנשים."])]);
  }
  /* A right password with no access. Anyone can open an account on the public sign-up, so the mails are
     limited: one a day for an address, ten a day in all. */
  const recent = [];
  async function blocked(req, email) {
    while (recent.length && recent[0].at < now() - 24 * HOUR) recent.shift();
    if (recent.length >= MAX_BLOCKED_MAILS || recent.some((r) => r.email === email)) return;
    recent.push({ email, at: now() });                          // before any wait, so a burst sends one
    try {
      const seen = rowsOf(await signins().select("email").eq("result", "blocked").gte("at", iso(now() - 24 * HOUR)).limit(MAX_BLOCKED_MAILS));
      if (seen.length >= MAX_BLOCKED_MAILS || seen.some((r) => r.email === email)) return;
    } catch (err) { if (!err.missingTable) log.error("[people] sign-in log:", err?.message); }
    await Promise.all([note(email, "blocked"), tell(owners, "PEAR Admin: ניסיון כניסה שנחסם", [`מישהו ניסה להיכנס לאדמין של PEAR עם ${email}, כתובת שאין לה גישה.`, "הכניסה נחסמה, ושום נתון לא נפתח.", where(req)])]);
  }

  return {
    find, team, entered, blocked,
    emails: async () => { try { return rowsOf(await table().select("email")).map((r) => r.email); } catch (err) { if (err.missingTable) return []; throw err; } },

    list: handler(async (req, res) => {
      const [people, brands, seen] = await Promise.all([
        table().select("*").order("created_at").then(rowsOf),
        getClient().from("brands").select("id,name").order("name").then(rowsOf),
        signins().select("email,at").eq("result", "entered").order("at", { ascending: false }).limit(1000).then(rowsOf),
      ]);
      const last = new Map(); for (const s of seen) if (!last.has(s.email)) last.set(s.email, s.at);
      res.json({ ok: true, me: req.adminEmail, owners, brands, people: people.map((p) => ({ ...p, last_at: last.get(p.email) || null })) });
    }),
    add: handler(async (req, res) => {
      const row = await checked(req.body || {}), { data, error } = await table().insert({ ...row, added_by: req.adminEmail }).select("*");
      if (error?.code === "23505") throw new InputError("הכתובת הזאת כבר ברשימה.", 409);
      const [person] = rowsOf({ data, error });
      res.status(201).json({ ok: true, person: { ...person, last_at: null } });
    }),
    save: handler(async (req, res) => {
      const { email, ...row } = await checked(req.body || {});
      const [person] = rowsOf(await table().update({ ...row, updated_at: iso() }).eq("email", email).select("*"));
      if (!person) throw new InputError("האדם הזה כבר לא ברשימה.", 404);
      res.json({ ok: true, person });
    }),
    remove: handler(async (req, res) => {
      const [gone] = rowsOf(await table().delete().eq("email", mailOf(req.body?.email)).select("email"));
      if (!gone) throw new InputError("האדם הזה כבר לא ברשימה.", 404);
      res.json({ ok: true });
    }),
  };
  async function checked(b) {
    const row = cleanPerson(b, owners);
    if (row.brand_id && !rowsOf(await getClient().from("brands").select("id").eq("id", row.brand_id)).length) throw new InputError("המותג הזה כבר לא קיים.");
    return row;
  }
}
