BEGIN;
-- Settlement timing must not constrain lifetime order earnings.
ALTER TABLE public.ezcater_portal_payments DROP CONSTRAINT IF EXISTS ezcater_portal_payments_check1;
ALTER TABLE public.ezcater_portal_payment_orders DROP CONSTRAINT IF EXISTS ezcater_portal_payment_orders_check;

-- Payment-order rows remain source evidence. Cross-payment order analytics must
-- use one latest financial observation, never SUM repeated lifetime totals.
CREATE OR REPLACE VIEW public.ezcater_portal_order_earnings AS
SELECT DISTINCT ON (o.account_key,o.order_uuid)
  o.account_key,o.order_uuid,o.order_id,o.order_number,o.store_number,
  p.recipient_id,o.food_total,o.commission,o.sales_tax,o.payment_transaction_fee,
  o.caterer_total_due AS net_earnings,o.raw_financial_row,
  o.payment_id AS source_payment_id,p.sent_on AS source_payment_date,p.fetched_at
FROM public.ezcater_portal_payment_orders o
JOIN public.ezcater_portal_payments p USING(account_key,payment_id)
ORDER BY o.account_key,o.order_uuid,p.sent_on DESC,p.fetched_at DESC,o.payment_id DESC;
COMMENT ON VIEW public.ezcater_portal_order_earnings IS
  'One latest observation per account/order; net earnings are not unpaid balance or cash received. Repeated orders across payments are not added together.';
COMMIT;
