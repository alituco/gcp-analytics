-- Add accounting review as a CC recipient without replacing franchisee recipients.

INSERT INTO public.franchisee_invoice_store_recipients (
  store_id,
  brand_key,
  franchisee_id,
  email,
  recipient_name,
  recipient_type,
  is_active
)
SELECT
  cfg.store_id,
  cfg.brand_key,
  cfg.franchisee_id,
  'rdoshi@magservicesinc.com',
  'Raj Doshi',
  'cc',
  true
FROM public.franchisee_invoice_store_settings cfg
WHERE cfg.brand_key = 'rusty_taco'
  AND cfg.invoice_generation_enabled = true
  AND NOT EXISTS (
    SELECT 1
    FROM public.franchisee_invoice_store_recipients existing
    WHERE existing.brand_key = cfg.brand_key
      AND existing.store_id = cfg.store_id
      AND lower(existing.email) = 'rdoshi@magservicesinc.com'
      AND existing.is_active = true
  )
ON CONFLICT (brand_key, store_id, lower(email), recipient_type)
WHERE is_active = true
DO NOTHING;
