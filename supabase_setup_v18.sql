-- Pear admin · v18 · the store a brand's measurements are counted under.
-- Run once in the Supabase project of the APP (the one with `sessions`).
-- Additive and safe to re-run. Until it runs, the Brands screen says so and the
-- store link is missing; usage counting and the guard are unaffected.

ALTER TABLE public.brands ADD COLUMN IF NOT EXISTS store_name TEXT;

-- The dashboard's store filter matches sessions.store_name exactly. A brand's
-- store_name is the same string, so one key can be read as one store.
CREATE INDEX IF NOT EXISTS sessions_store_created_idx
  ON public.sessions (store_name, created_at DESC);
