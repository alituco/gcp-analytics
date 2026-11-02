-- Apply explicitly to the approved production database after verifying the
-- store recipient lists. Deployments do not automatically execute migrations.
-- Only the Rusty Taco invoice redirect and subject label are changed.
DO $rollout$
DECLARE
  settings public.franchisee_invoice_run_settings%ROWTYPE;
BEGIN
  SELECT * INTO settings
  FROM public.franchisee_invoice_run_settings
  WHERE brand_key = 'rusty_taco'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rusty Taco invoice run settings are missing';
  END IF;

  IF settings.recipient_override_email IS NULL
     AND settings.subject_label = 'ROYALTY / AD FUND' THEN
    RETURN;
  END IF;

  IF settings.recipient_override_email IS DISTINCT FROM 'aaltaraif@galacapitalpartners.com'
     OR settings.subject_label IS DISTINCT FROM 'TEST / INTERNAL REVIEW' THEN
    RAISE EXCEPTION 'Invoice settings changed; review before applying the live-delivery rollout';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.franchisee_billing_runs
    WHERE brand_key = 'rusty_taco'
      AND status IN ('queued', 'running')
  ) THEN
    RAISE EXCEPTION 'Wait for the active invoice run to finish before changing delivery settings';
  END IF;

  UPDATE public.franchisee_invoice_run_settings
  SET recipient_override_email = NULL,
      subject_label = 'ROYALTY / AD FUND',
      updated_by_user_id = NULL,
      updated_at = now()
  WHERE brand_key = 'rusty_taco';
END;
$rollout$;
