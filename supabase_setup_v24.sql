-- Pear admin · v24 · notifications to phones and computers (lib/push.js).
-- Run once in the Supabase project of the APP (the one with `sessions` and `brands`), after v23.
-- Additive and safe to re-run. Until it runs, nothing is sent and the personal page says so.

-- The server's own key pair for web push, made by the server at first use. One row, ever: replacing it would
-- silence every device that already agreed.
CREATE TABLE IF NOT EXISTS public.push_keys (
  id          INT  PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  public_key  TEXT NOT NULL,
  private_key TEXT NOT NULL
);

-- One row for each device that agreed. env: a device added on the preview gets nothing from the live admin.
CREATE TABLE IF NOT EXISTS public.push_devices (
  endpoint   TEXT        PRIMARY KEY,
  email      TEXT        NOT NULL,
  p256dh     TEXT        NOT NULL,
  auth       TEXT        NOT NULL,
  kinds      TEXT[]      NOT NULL,
  env        TEXT        NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS push_devices_email_idx ON public.push_devices (email);

-- What was already sent by the clock, so that nothing arrives twice.
CREATE TABLE IF NOT EXISTS public.push_sent (
  key TEXT        PRIMARY KEY,
  at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Same security model as `sessions` and `brands`: RLS on, only the service role reads or writes.
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['push_keys', 'push_devices', 'push_sent'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon, authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
    EXECUTE format('DROP POLICY IF EXISTS "service role" ON public.%I', t);
    EXECUTE format('CREATE POLICY "service role" ON public.%I FOR ALL TO service_role USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;
NOTIFY pgrst, 'reload schema';
