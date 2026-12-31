-- Pear admin · v22 · the personal page (own details, own Google account), and tasks done together.
-- Run once in the Supabase project of the APP (the one with `sessions` and `brands`), after v21.
-- Additive and safe to re-run. Until it runs, the personal page says so; nothing else changes.

-- details is one JSON object, so a new field on the page needs no new SQL. lib/profile.js checks what goes in.
CREATE TABLE IF NOT EXISTS public.admin_profiles (
  email      TEXT        PRIMARY KEY,
  details    JSONB       NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One Google account per admin. The refresh token is stored encrypted (AES-256-GCM, lib/google.js).
-- It replaces google_connection (v20), which held one shared account and was never used.
CREATE TABLE IF NOT EXISTS public.google_accounts (
  email         TEXT        PRIMARY KEY,               -- the admin
  google_email  TEXT        NOT NULL,                  -- the account they approved
  refresh_token TEXT        NOT NULL,
  connected_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Whose calendar holds the event: a retry, by anyone, must find the same event and not open a second one.
ALTER TABLE public.meetings ADD COLUMN IF NOT EXISTS calendar_of TEXT;

-- A task may belong to several people. The one assignee of v21 moves into the list, once.
ALTER TABLE public.tasks ADD COLUMN IF NOT EXISTS assignees TEXT[] NOT NULL DEFAULT '{}';
UPDATE public.tasks SET assignees = ARRAY[assignee], assignee = NULL WHERE assignee IS NOT NULL;

-- What people wrote on a task. 'proof' says what was done when it was finished, 'event' is written by the server.
CREATE TABLE IF NOT EXISTS public.task_notes (
  id         UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id    UUID        NOT NULL REFERENCES public.tasks(id) ON DELETE CASCADE,
  author     TEXT        NOT NULL,
  kind       TEXT        NOT NULL DEFAULT 'note' CHECK (kind IN ('note', 'proof', 'event')),
  body       TEXT,
  has_image  BOOLEAN     NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS task_notes_task_idx ON public.task_notes (task_id, created_at);

-- Screenshots, apart from the notes so that reading a list never carries them. The browser shrinks them first.
CREATE TABLE IF NOT EXISTS public.task_images (
  note_id UUID PRIMARY KEY REFERENCES public.task_notes(id) ON DELETE CASCADE,
  mime    TEXT NOT NULL,
  data    TEXT NOT NULL                                -- base64
);

-- Same security model as `sessions` and `brands`: RLS on, only the service role reads or writes.
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['admin_profiles', 'google_accounts', 'task_notes', 'task_images'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon, authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
    EXECUTE format('DROP POLICY IF EXISTS "service role" ON public.%I', t);
    EXECUTE format('CREATE POLICY "service role" ON public.%I FOR ALL TO service_role USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;
NOTIFY pgrst, 'reload schema';
