-- Correct invoice computed totals now that invoices can include prior-period adjustments.

CREATE OR REPLACE VIEW public.franchisee_invoice_computed_totals AS
SELECT
  l.invoice_id,
  COALESCE(SUM(l.net_sales_delta) FILTER (
    WHERE l.line_type = 'current_charge'
      AND l.fee_type = 'royalty'
  ), 0)::numeric(14,2) AS current_net_sales_basis,
  COALESCE(SUM(l.line_amount) FILTER (
    WHERE l.line_type = 'current_charge' AND l.fee_type = 'royalty'
  ), 0)::numeric(14,2) AS current_royalty_amount,
  COALESCE(SUM(l.line_amount) FILTER (
    WHERE l.line_type = 'current_charge' AND l.fee_type = 'ad_fund'
  ), 0)::numeric(14,2) AS current_ad_fund_amount,
  COALESCE(SUM(l.line_amount) FILTER (
    WHERE l.line_type = 'prior_period_adjustment' AND l.fee_type = 'royalty'
  ), 0)::numeric(14,2) AS adjustment_royalty_amount,
  COALESCE(SUM(l.line_amount) FILTER (
    WHERE l.line_type = 'prior_period_adjustment' AND l.fee_type = 'ad_fund'
  ), 0)::numeric(14,2) AS adjustment_ad_fund_amount,
  COALESCE(SUM(l.line_amount) FILTER (
    WHERE l.line_type = 'manual_adjustment'
  ), 0)::numeric(14,2) AS manual_adjustment_amount,
  COALESCE(SUM(l.line_amount), 0)::numeric(14,2) AS total_amount
FROM public.franchisee_invoice_lines l
GROUP BY l.invoice_id;

COMMENT ON VIEW public.franchisee_invoice_computed_totals IS
  'Computed invoice totals from immutable invoice lines. Current net sales is counted from royalty current-charge lines only to avoid double counting ad fund rows.';
