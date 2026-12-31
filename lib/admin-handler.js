/* The shared express wrapper of the outreach, meetings and tasks handlers: input errors become a 400 with
   the Hebrew sentence, a table that was not created yet names the SQL file, the rest is a 500. */
export class InputError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const MISSING = new Set(["42P01", "PGRST205", "PGRST202", "42883", "PGRST204", "42703"]);   // the last two: a column

/** The data of a Supabase answer, or a thrown error. */
export function rowsOf({ data, error }) {
  if (!error) return data;
  const e = new Error(error.message);
  e.missingTable = MISSING.has(error.code);
  throw e;
}

export const makeHandler = (tag, log = console, sql = "supabase_setup_v20.sql") => (run) => async (req, res) => {
  res.set("Cache-Control", "no-store, no-cache, must-revalidate");
  try { await run(req, res); }
  catch (err) {
    if (err instanceof InputError) return res.status(err.status).json({ ok: false, error: "invalid", message: err.message });
    if (err.missingTable) {
      return res.status(503).json({ ok: false, error: "missing_table", missingTable: true,
        message: `הטבלאות עדיין לא נוצרו. יש להריץ את ${sql} בפרויקט ה-Supabase של האפליקציה.` });
    }
    log.error(`[${tag}]`, err?.message);
    res.status(500).json({ ok: false, error: "failed", message: "הפעולה נכשלה. אפשר לנסות שוב." });
  }
};

const PAGE = 1000;   // the REST API never returns more rows than this in one answer
/** Every row of a query, page by page. `build` must return a fresh, fully ordered query. */
export async function allRows(build, max) {
  const out = [];
  while (out.length < max) {
    const rows = rowsOf(await build().range(out.length, Math.min(out.length + PAGE, max) - 1)) || [];
    out.push(...rows);
    if (rows.length < PAGE) break;
  }
  return out;
}
