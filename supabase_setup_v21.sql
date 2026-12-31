-- Pear admin · v21 · tasks, and the names the admins go by.
-- Run once in the Supabase project of the APP (the one with `sessions` and `brands`), after v20.
-- Additive and safe to re-run. Until it runs, the tasks screen says so; nothing else changes.

CREATE TABLE IF NOT EXISTS public.tasks (
  id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  title       TEXT        NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  details     TEXT,
  topic       TEXT        NOT NULL DEFAULT 'כללי' CHECK (length(topic) BETWEEN 1 AND 40),
  status      TEXT        NOT NULL DEFAULT 'todo'
              CHECK (status IN ('todo', 'doing', 'waiting', 'stuck', 'done', 'cancelled')),
  assignee    TEXT,                                    -- an admin's email; NULL = nobody yet
  due_on      DATE,
  urgent      BOOLEAN     NOT NULL DEFAULT false,
  created_by  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  done_at     TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS tasks_created_idx ON public.tasks (created_at DESC);

-- What an admin is called on screen. Two addresses with one name are one person.
CREATE TABLE IF NOT EXISTS public.admin_people (
  email      TEXT        PRIMARY KEY,
  name       TEXT        NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Same security model as `sessions` and `brands`: RLS on, only the service role reads or writes.
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['tasks', 'admin_people'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon, authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
    EXECUTE format('DROP POLICY IF EXISTS "service role" ON public.%I', t);
    EXECUTE format('CREATE POLICY "service role" ON public.%I FOR ALL TO service_role USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;
NOTIFY pgrst, 'reload schema';
