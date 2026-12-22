-- =============================================================================
-- PEAR · Supabase Setup V11 - brands + brand_usage (per-brand keys and limits)
-- =============================================================================
--
-- brands        one row per store: its public key (data-pear-key="pk_..."), the
--               domains allowed to embed the fitting room, on/off, monthly limit
-- brand_usage   counted calls per brand, UTC day and kind (realtime, photo_tryon,
--               body_estimate, classify_images, garment_category, garment_box,
--               garment_fit, classify_garment)
-- increment_brand_usage()  adds a call atomically and answers the month's total.
--               With p_limit it refuses (allowed = false, nothing added) once the
--               month's total has reached it; calls of one brand queue on its row,
--               so two calls at the same moment cannot both take the last one.
--
-- Written by the fitting room's server (Pear: lib/brands.js) and by this admin's
-- Brands screen, both with the service role. No shopper data.
--
-- Additive: two new tables and one function; touches nothing that exists. Safe to
-- run twice. Until it runs, Pear keeps working (BRAND_ENFORCE=log) and the Brands
-- screen says the table is missing.
--
-- HOW TO RUN: Supabase -> the APP project (the one with sessions / room_events, not
-- the admin login project) -> SQL Editor -> paste this file -> Run.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.brands (
  id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  name            TEXT        NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  public_key      TEXT        NOT NULL UNIQUE CHECK (public_key ~ '^pk_[A-Za-z0-9]{16,64}$'),
  allowed_domains TEXT[]      NOT NULL DEFAULT '{}',
  active          BOOLEAN     NOT NULL DEFAULT TRUE,
  monthly_limit   INTEGER     CHECK (monthly_limit IS NULL OR monthly_limit >= 0),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.brand_usage (
  brand_id UUID    NOT NULL REFERENCES public.brands(id) ON DELETE CASCADE,
  day      DATE    NOT NULL,
  kind     TEXT    NOT NULL CHECK (length(kind) BETWEEN 1 AND 40),
  count    INTEGER NOT NULL DEFAULT 0 CHECK (count >= 0),
  PRIMARY KEY (brand_id, day, kind)
);

CREATE INDEX IF NOT EXISTS idx_brand_usage_day ON public.brand_usage (day DESC);

-- Same security model as `sessions`: RLS on with no policy, so only the service role
-- reads or writes.
ALTER TABLE public.brands      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.brand_usage ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.brands, public.brand_usage FROM anon, authenticated;
GRANT  ALL ON public.brands, public.brand_usage TO service_role;

CREATE OR REPLACE FUNCTION public.increment_brand_usage(
  p_brand_id UUID,
  p_kind     TEXT,
  p_limit    INTEGER DEFAULT NULL
) RETURNS TABLE (allowed BOOLEAN, month_total BIGINT)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_day   DATE := (now() AT TIME ZONE 'utc')::date;
  v_total BIGINT;
BEGIN
  IF p_limit IS NOT NULL THEN
    PERFORM 1 FROM public.brands b WHERE b.id = p_brand_id FOR UPDATE;
  END IF;

  SELECT COALESCE(SUM(u.count), 0) INTO v_total
    FROM public.brand_usage u
   WHERE u.brand_id = p_brand_id
     AND u.day >= date_trunc('month', v_day)::date
     AND u.day <= v_day;

  IF p_limit IS NOT NULL AND v_total >= p_limit THEN
    RETURN QUERY SELECT FALSE, v_total;
    RETURN;
  END IF;

  INSERT INTO public.brand_usage AS u (brand_id, day, kind, count)
  VALUES (p_brand_id, v_day, p_kind, 1)
  ON CONFLICT (brand_id, day, kind) DO UPDATE SET count = u.count + 1;

  RETURN QUERY SELECT TRUE, v_total + 1;
END;
$$;

-- A function in `public` is callable by anyone holding the public anon key unless revoked.
REVOKE ALL ON FUNCTION public.increment_brand_usage(UUID, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.increment_brand_usage(UUID, TEXT, INTEGER) TO service_role;

-- PostgREST picks the new tables and function up at once.
NOTIFY pgrst, 'reload schema';
