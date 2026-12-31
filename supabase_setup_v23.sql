-- Pear admin · v23 · people we work with (their access), and a log of sign-ins.
-- Run once in the Supabase project of the APP (the one with `sessions` and `brands`), after v22.
-- Additive and safe to re-run. Until it runs, only ADMIN_EMAILS can enter, as before.

-- kind 'brand': sees only the data of brand_id. kind 'team': opens only the rooms in `access`.
-- The brand is kept by id, so renaming its store keeps the access right, and a deleted brand ends it.
CREATE TABLE IF NOT EXISTS public.people (
  email      TEXT        PRIMARY KEY CHECK (email = lower(email)),
  name       TEXT        NOT NULL,
  role       TEXT,
  kind       TEXT        NOT NULL CHECK (kind IN ('brand', 'team')),
  brand_id   UUID,
  access     TEXT[]      NOT NULL DEFAULT '{}',
  active     BOOLEAN     NOT NULL DEFAULT true,
  added_by   TEXT        NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (kind <> 'brand' OR brand_id IS NOT NULL)
);

-- Sign-ins of anyone who is not an owner. 'blocked' is a right password on an address with no access.
CREATE TABLE IF NOT EXISTS public.admin_signins (
  id     BIGINT      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email  TEXT        NOT NULL,
  result TEXT        NOT NULL CHECK (result IN ('entered', 'blocked')),
  at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_signins_idx ON public.admin_signins (result, at DESC);

-- Same security model as `sessions` and `brands`: RLS on, only the service role reads or writes.
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['people', 'admin_signins'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon, authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
    EXECUTE format('DROP POLICY IF EXISTS "service role" ON public.%I', t);
    EXECUTE format('CREATE POLICY "service role" ON public.%I FOR ALL TO service_role USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;
NOTIFY pgrst, 'reload schema';
