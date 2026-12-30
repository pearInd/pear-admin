-- Pear admin · v20 · outreach (contacts + metrics), meetings, and the Google connection.
-- Run once in the Supabase project of the APP (the one with `sessions` and `brands`).
-- Additive and safe to re-run. Until it runs, the two new screens say so; nothing else changes.

-- ── Outreach ────────────────────────────────────────────────────────────────
-- One row per person. contact_key identifies them across updates (a LinkedIn URL, an email);
-- the server derives it from channel + name + company when an agent sends none.
CREATE TABLE IF NOT EXISTS public.outreach_contacts (
  id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  contact_key     TEXT        NOT NULL UNIQUE CHECK (length(contact_key) BETWEEN 1 AND 300),
  name            TEXT        NOT NULL DEFAULT '',
  company         TEXT,
  role            TEXT,
  country         TEXT,
  channel         TEXT,
  request_sent_at TIMESTAMPTZ,
  accepted_at     TIMESTAMPTZ,
  pitch_sent_at   TIMESTAMPTZ,
  followup_at     TIMESTAMPTZ,
  replied_at      TIMESTAMPTZ,
  status          TEXT,
  notes           TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS outreach_contacts_updated_idx ON public.outreach_contacts (updated_at DESC);

CREATE TABLE IF NOT EXISTS public.outreach_metrics (
  source      TEXT        NOT NULL CHECK (length(source) BETWEEN 1 AND 40),
  key         TEXT        NOT NULL CHECK (length(key) BETWEEN 1 AND 60),
  value       NUMERIC     NOT NULL,
  captured_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (source, key, captured_at)      -- a retried delivery is stored once
);
CREATE INDEX IF NOT EXISTS outreach_metrics_time_idx ON public.outreach_metrics (captured_at DESC);

-- Atomic partial upsert: a field that is absent or null keeps what is stored, so two agents
-- can update different fields of one person without erasing each other's.
CREATE OR REPLACE FUNCTION public.outreach_upsert_contacts(p_rows JSONB)
RETURNS INTEGER
LANGUAGE sql
SET search_path = ''
AS $$
  WITH up AS (
    INSERT INTO public.outreach_contacts AS c
      (contact_key, name, company, role, country, channel, request_sent_at, accepted_at,
       pitch_sent_at, followup_at, replied_at, status, notes)
    SELECT r.contact_key, COALESCE(r.name, ''), r.company, r.role, r.country, r.channel, r.request_sent_at,
           r.accepted_at, r.pitch_sent_at, r.followup_at, r.replied_at, r.status, r.notes
    FROM jsonb_to_recordset(p_rows) AS r(
      contact_key TEXT, name TEXT, company TEXT, role TEXT, country TEXT, channel TEXT,
      request_sent_at TIMESTAMPTZ, accepted_at TIMESTAMPTZ, pitch_sent_at TIMESTAMPTZ,
      followup_at TIMESTAMPTZ, replied_at TIMESTAMPTZ, status TEXT, notes TEXT)
    ORDER BY r.contact_key                    -- one lock order: parallel batches cannot deadlock
    ON CONFLICT (contact_key) DO UPDATE SET
      name            = COALESCE(NULLIF(EXCLUDED.name, ''), c.name),
      company         = COALESCE(EXCLUDED.company, c.company),
      role            = COALESCE(EXCLUDED.role, c.role),
      country         = COALESCE(EXCLUDED.country, c.country),
      channel         = COALESCE(EXCLUDED.channel, c.channel),
      request_sent_at = COALESCE(EXCLUDED.request_sent_at, c.request_sent_at),
      accepted_at     = COALESCE(EXCLUDED.accepted_at, c.accepted_at),
      pitch_sent_at   = COALESCE(EXCLUDED.pitch_sent_at, c.pitch_sent_at),
      followup_at     = COALESCE(EXCLUDED.followup_at, c.followup_at),
      replied_at      = COALESCE(EXCLUDED.replied_at, c.replied_at),
      status          = COALESCE(EXCLUDED.status, c.status),
      notes           = COALESCE(EXCLUDED.notes, c.notes),
      updated_at      = now()
    RETURNING 1
  )
  SELECT count(*)::INTEGER FROM up;
$$;
REVOKE ALL ON FUNCTION public.outreach_upsert_contacts(JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.outreach_upsert_contacts(JSONB) TO service_role;

-- ── Meetings ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.meetings (
  id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),   -- also the Google event id, so a retry cannot book twice
  brand_name      TEXT        NOT NULL,
  site_domain     TEXT,
  contact_name    TEXT        NOT NULL,
  contact_email   TEXT        NOT NULL,
  extra_email     TEXT,                                                -- an internal address that gets a hidden copy
  starts_at       TIMESTAMPTZ NOT NULL,
  duration_min    INTEGER     NOT NULL CHECK (duration_min BETWEEN 10 AND 240),
  lang            TEXT        NOT NULL DEFAULT 'he' CHECK (lang IN ('he', 'en')),
  subject         TEXT        NOT NULL DEFAULT '',
  invite_text     TEXT        NOT NULL DEFAULT '',
  status          TEXT        NOT NULL DEFAULT 'draft'
                  CHECK (status IN ('draft', 'sending', 'sent', 'failed', 'cancelled')),
  meet_link       TEXT,
  event_link      TEXT,
  error           TEXT,
  created_by      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at         TIMESTAMPTZ
);
-- What the meeting is about and how we prepare for it. Internal: never in the invite, the mail or the calendar event.
ALTER TABLE public.meetings
  ADD COLUMN IF NOT EXISTS meeting_type TEXT,
  ADD COLUMN IF NOT EXISTS purpose      TEXT,
  ADD COLUMN IF NOT EXISTS highlights   TEXT,
  ADD COLUMN IF NOT EXISTS notes        TEXT,
  ADD COLUMN IF NOT EXISTS prep         JSONB;                         -- six editable texts, see PREP in lib/meetings.js
CREATE INDEX IF NOT EXISTS meetings_starts_idx ON public.meetings (starts_at DESC);

-- The one Google connection. The refresh token is stored encrypted (AES-256-GCM, lib/google.js).
CREATE TABLE IF NOT EXISTS public.google_connection (
  id            INTEGER     PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  email         TEXT        NOT NULL,
  refresh_token TEXT        NOT NULL,
  connected_by  TEXT,
  connected_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Same security model as `sessions` and `brands`: RLS on, only the service role reads or writes.
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['outreach_contacts', 'outreach_metrics', 'meetings', 'google_connection'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon, authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
    EXECUTE format('DROP POLICY IF EXISTS "service role" ON public.%I', t);
    EXECUTE format('CREATE POLICY "service role" ON public.%I FOR ALL TO service_role USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;
NOTIFY pgrst, 'reload schema';
