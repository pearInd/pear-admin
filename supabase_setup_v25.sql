-- Pear admin · v25 · iPhone widgets (lib/widget.js).
-- Run once in the Supabase project of the APP (the one with `sessions` and `brands`), after v24.
-- Additive and safe to re-run. Until it runs, the personal page says that widgets are not ready.

-- One row for each phone. Neither the one-time code nor the phone's token is stored, only their SHA-256.
-- env: a phone connected on the preview has no access to the live admin.
CREATE TABLE IF NOT EXISTS public.admin_widgets (
  id           UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  email        TEXT        NOT NULL,
  env          TEXT        NOT NULL,
  code_hash    TEXT        UNIQUE,
  code_until   TIMESTAMPTZ,
  token_hash   TEXT        UNIQUE,
  device       TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS admin_widgets_email_idx ON public.admin_widgets (email);

-- Only the server (service_role) may touch it: no browser role has any access.
ALTER TABLE public.admin_widgets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admin_widgets FROM anon, authenticated;
GRANT ALL ON public.admin_widgets TO service_role;
DROP POLICY IF EXISTS "service role" ON public.admin_widgets;
CREATE POLICY "service role" ON public.admin_widgets FOR ALL TO service_role USING (true) WITH CHECK (true);
NOTIFY pgrst, 'reload schema';
