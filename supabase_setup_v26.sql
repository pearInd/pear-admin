-- Pear admin · v26 · a tap on an iPhone widget opens the app on the right page (lib/widget.js).
-- Run once in the Supabase project of the APP, after v25. Additive and safe to re-run.
-- Until it runs, the tap opens the app on its own page.
ALTER TABLE public.admin_widgets ADD COLUMN IF NOT EXISTS open_room TEXT;
ALTER TABLE public.admin_widgets ADD COLUMN IF NOT EXISTS open_at   TIMESTAMPTZ;
NOTIFY pgrst, 'reload schema';
