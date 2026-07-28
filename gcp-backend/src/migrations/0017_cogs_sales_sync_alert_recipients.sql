ALTER TABLE public.cogs_sales_sync_settings
  ADD COLUMN IF NOT EXISTS alert_recipient_emails text[] NOT NULL
  DEFAULT ARRAY['aaltaraif@galacapitalpartners.com']::text[];

UPDATE public.cogs_sales_sync_settings
SET alert_recipient_emails =
  ARRAY['aaltaraif@galacapitalpartners.com']::text[]
WHERE COALESCE(cardinality(alert_recipient_emails), 0) = 0;
