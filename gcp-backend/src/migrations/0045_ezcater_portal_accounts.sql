BEGIN;

-- Existing evidence belongs to the original Rusty login. Transitional defaults
-- are removed below so every future write must choose its source account.
ALTER TABLE public.ezcater_portal_settings ADD COLUMN account_key text NOT NULL DEFAULT 'rusty_taco';
ALTER TABLE public.ezcater_portal_settings DROP CONSTRAINT ezcater_portal_settings_pkey;
ALTER TABLE public.ezcater_portal_settings DROP COLUMN id;
ALTER TABLE public.ezcater_portal_settings ADD PRIMARY KEY (account_key);
ALTER TABLE public.ezcater_portal_settings ADD CHECK (account_key ~ '^[a-z][a-z0-9_]{0,63}$');
ALTER TABLE public.ezcater_portal_settings ALTER COLUMN account_key DROP DEFAULT;
INSERT INTO public.ezcater_portal_settings(account_key,enabled,email_enabled,email_recipients)
VALUES ('dunn_brothers',false,false,'{}');

ALTER TABLE public.ezcater_portal_runs ADD COLUMN account_key text NOT NULL DEFAULT 'rusty_taco' REFERENCES public.ezcater_portal_settings(account_key);
ALTER TABLE public.ezcater_portal_alerts ADD COLUMN account_key text NOT NULL DEFAULT 'rusty_taco' REFERENCES public.ezcater_portal_settings(account_key);
ALTER TABLE public.ezcater_portal_payments ADD COLUMN account_key text NOT NULL DEFAULT 'rusty_taco' REFERENCES public.ezcater_portal_settings(account_key);
ALTER TABLE public.ezcater_portal_payment_orders ADD COLUMN account_key text NOT NULL DEFAULT 'rusty_taco';
ALTER TABLE public.ezcater_portal_payment_ad_spend ADD COLUMN account_key text NOT NULL DEFAULT 'rusty_taco';
ALTER TABLE public.ezcater_portal_run_payments ADD COLUMN account_key text NOT NULL DEFAULT 'rusty_taco';
ALTER TABLE public.ezcater_portal_source_snapshots ADD COLUMN account_key text NOT NULL DEFAULT 'rusty_taco' REFERENCES public.ezcater_portal_settings(account_key);
-- Verified routing is managed by the application registry; future brands do not
-- require expanding a database enum. Unmapped remains an explicit safe route.
ALTER TABLE public.ezcater_portal_source_snapshots DROP CONSTRAINT ezcater_portal_source_snapshots_brand_key_check;
ALTER TABLE public.ezcater_portal_source_snapshots ADD CHECK (brand_key ~ '^[a-z][a-z0-9_]{0,63}$');

ALTER TABLE public.ezcater_portal_runs DROP CONSTRAINT ezcater_portal_runs_schedule_slot_key;
ALTER TABLE public.ezcater_portal_runs ADD UNIQUE(account_key,schedule_slot), ADD UNIQUE(account_key,id);
ALTER TABLE public.ezcater_portal_alerts DROP CONSTRAINT ezcater_portal_alerts_dedupe_key_key;
ALTER TABLE public.ezcater_portal_alerts DROP CONSTRAINT ezcater_portal_alerts_run_id_fkey;
ALTER TABLE public.ezcater_portal_alerts ADD UNIQUE(account_key,dedupe_key),
  ADD FOREIGN KEY(account_key,run_id) REFERENCES public.ezcater_portal_runs(account_key,id);
ALTER TABLE public.ezcater_portal_run_payments DROP CONSTRAINT ezcater_portal_run_payments_run_id_fkey;
ALTER TABLE public.ezcater_portal_run_payments DROP CONSTRAINT ezcater_portal_run_payments_pkey;
ALTER TABLE public.ezcater_portal_run_payments ADD PRIMARY KEY(account_key,run_id,payment_id),
  ADD FOREIGN KEY(account_key,run_id) REFERENCES public.ezcater_portal_runs(account_key,id) ON DELETE CASCADE;

-- Drop dependent keys first, then replace financial identity atomically.
ALTER TABLE public.ezcater_portal_payment_orders DROP CONSTRAINT ezcater_portal_payment_orders_payment_id_fkey;
ALTER TABLE public.ezcater_portal_payment_ad_spend DROP CONSTRAINT ezcater_portal_payment_ad_spend_payment_id_fkey;
ALTER TABLE public.ezcater_portal_payments DROP CONSTRAINT ezcater_portal_payments_pkey;
ALTER TABLE public.ezcater_portal_payments ADD PRIMARY KEY(account_key,payment_id);
ALTER TABLE public.ezcater_portal_payment_orders DROP CONSTRAINT ezcater_portal_payment_orders_pkey;
ALTER TABLE public.ezcater_portal_payment_orders DROP CONSTRAINT ezcater_portal_payment_orders_payment_id_order_uuid_key;
ALTER TABLE public.ezcater_portal_payment_orders DROP CONSTRAINT ezcater_portal_payment_orders_payment_id_order_number_key;
ALTER TABLE public.ezcater_portal_payment_orders ADD PRIMARY KEY(account_key,payment_id,payment_item_id),
  ADD UNIQUE(account_key,payment_id,order_uuid), ADD UNIQUE(account_key,payment_id,order_number),
  ADD FOREIGN KEY(account_key,payment_id) REFERENCES public.ezcater_portal_payments(account_key,payment_id) ON DELETE CASCADE;
ALTER TABLE public.ezcater_portal_payment_ad_spend DROP CONSTRAINT ezcater_portal_payment_ad_spend_pkey;
ALTER TABLE public.ezcater_portal_payment_ad_spend ADD PRIMARY KEY(account_key,payment_id,row_index),
  ADD FOREIGN KEY(account_key,payment_id) REFERENCES public.ezcater_portal_payments(account_key,payment_id) ON DELETE CASCADE;

ALTER TABLE public.ezcater_portal_source_snapshots DROP CONSTRAINT ezcater_portal_source_snapshots_payment_id_snapshot_id_key;
ALTER TABLE public.ezcater_portal_source_snapshots ADD UNIQUE(account_key,payment_id,snapshot_id), ADD UNIQUE(account_key,payment_id,id);
-- Source evidence deliberately has no FK to financial payments: incomplete
-- captures are valid archives. These reverse links prevent cross-account joins.
ALTER TABLE public.ezcater_portal_payments DROP CONSTRAINT ezcater_portal_payments_source_snapshot_id_fkey;
ALTER TABLE public.ezcater_portal_run_payments DROP CONSTRAINT ezcater_portal_run_payments_source_snapshot_id_fkey;
ALTER TABLE public.ezcater_portal_payments ADD FOREIGN KEY(account_key,payment_id,source_snapshot_id)
  REFERENCES public.ezcater_portal_source_snapshots(account_key,payment_id,id);
ALTER TABLE public.ezcater_portal_run_payments ADD FOREIGN KEY(account_key,payment_id,source_snapshot_id)
  REFERENCES public.ezcater_portal_source_snapshots(account_key,payment_id,id);

ALTER TABLE public.ezcater_portal_runs ALTER COLUMN account_key DROP DEFAULT;
ALTER TABLE public.ezcater_portal_alerts ALTER COLUMN account_key DROP DEFAULT;
ALTER TABLE public.ezcater_portal_payments ALTER COLUMN account_key DROP DEFAULT;
ALTER TABLE public.ezcater_portal_payment_orders ALTER COLUMN account_key DROP DEFAULT;
ALTER TABLE public.ezcater_portal_payment_ad_spend ALTER COLUMN account_key DROP DEFAULT;
ALTER TABLE public.ezcater_portal_run_payments ALTER COLUMN account_key DROP DEFAULT;
ALTER TABLE public.ezcater_portal_source_snapshots ALTER COLUMN account_key DROP DEFAULT;

DROP INDEX public.ezcater_portal_payments_sent_on_idx;
CREATE INDEX ezcater_portal_payments_sent_on_idx ON public.ezcater_portal_payments(account_key,sent_on DESC,payment_id);
DROP INDEX public.ezcater_portal_payment_orders_store_idx;
CREATE INDEX ezcater_portal_payment_orders_store_idx ON public.ezcater_portal_payment_orders(account_key,store_number,payment_id);
CREATE INDEX ezcater_portal_runs_account_recent ON public.ezcater_portal_runs(account_key,created_at DESC);
CREATE INDEX ezcater_portal_runs_account_due ON public.ezcater_portal_runs(account_key,not_before,created_at) WHERE status='queued';
CREATE INDEX ezcater_portal_alerts_account_recent ON public.ezcater_portal_alerts(account_key,created_at DESC);
DROP INDEX public.ezcater_portal_source_snapshots_status_idx;
CREATE INDEX ezcater_portal_source_snapshots_status_idx ON public.ezcater_portal_source_snapshots(account_key,upload_status,updated_at DESC);

-- Worker leadership and heartbeat remain global singletons.
COMMIT;
