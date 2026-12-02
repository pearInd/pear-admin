-- =============================================================================
-- PEAR · Supabase Setup V10 — gender on users + sessions
-- =============================================================================
-- Adds an optional gender so the admin can show height / weight / size
-- distributions split by gender. Values: 'male' | 'female' (NULL = not stated).
-- Additive: two nullable columns; existing rows stay NULL ("not stated").
--
-- HOW TO RUN: Supabase -> the app project -> SQL Editor -> paste this file -> Run.
-- =============================================================================

ALTER TABLE public.users    ADD COLUMN IF NOT EXISTS gender TEXT
  CHECK (gender IS NULL OR gender IN ('male', 'female'));
ALTER TABLE public.sessions ADD COLUMN IF NOT EXISTS gender TEXT
  CHECK (gender IS NULL OR gender IN ('male', 'female'));
