import { useEffect, useId, useRef, useState } from "react";
import type { DbacSalesResponse } from "./types";
import { AVERAGE_ORDER_VALUE_DESCRIPTION } from "./financialPresentation";
import styles from "./DbacSalesDashboard.module.css";

export function SalesInfo({
  data,
  itemsView,
}: {
  data: DbacSalesResponse | null;
  itemsView: boolean;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const events = !data || data.financialBasis === "sales_events";
  const comparisonAvailable = itemsView
    ? data?.coverage.itemComparisonAvailable
    : data?.coverage.comparisonAvailable;
  const unknownSources = data?.sources.some(
    (source) => source.source === "unavailable" && source.orders > 0,
  );

  useEffect(() => {
    if (!open) return;
    closeButton.current?.focus();
    const dismissOutside = (event: Event) => {
      if (event.target instanceof Node && !root.current?.contains(event.target))
        setOpen(false);
    };
    const dismissEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener("pointerdown", dismissOutside);
    document.addEventListener("focusin", dismissOutside);
    document.addEventListener("keydown", dismissEscape);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside);
      document.removeEventListener("focusin", dismissOutside);
      document.removeEventListener("keydown", dismissEscape);
    };
  }, [open]);

  return (
    <div ref={root} className={styles.salesInfo}>
      <button
        ref={trigger}
        type="button"
        className={styles.infoTrigger}
        aria-label="About sales calculations"
        aria-expanded={open}
        aria-controls={id}
        aria-haspopup="dialog"
        onClick={() => setOpen((value) => !value)}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
          <circle
            cx="12"
            cy="12"
            r="9"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          />
          <path
            d="M12 11v6"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          <circle cx="12" cy="7.5" r="1" fill="currentColor" />
        </svg>
      </button>
      {open && (
        <div
          id={id}
          className={styles.infoPopover}
          role="dialog"
          aria-labelledby={`${id}-title`}
        >
          <div className={styles.infoHeading}>
            <h2 id={`${id}-title`}>Sales information</h2>
            <button
              ref={closeButton}
              type="button"
              className={styles.infoClose}
              aria-label="Close sales information"
              onClick={() => {
                setOpen(false);
                trigger.current?.focus();
              }}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
                <path
                  d="m6 6 12 12M18 6 6 18"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          </div>
          <dl className={styles.infoDefinitions}>
            <div>
              <dt>Net sales</dt>
              <dd>
                {events
                  ? "After discounts and sales reversals. Shipping and taxes are included in total sales."
                  : "Captured merchandise sales after discounts. Refunds show the orders’ lifetime captured refunds."}
              </dd>
            </div>
            <div>
              <dt>Dates</dt>
              <dd>
                {data?.filters.dateBasis === "invoice"
                  ? "Initial sales, quantities and order counts use the recorded invoice date, then planned invoice/ship date, then entered/order date when no invoice date is available. Later edits and reversals retain their activity dates. Amounts and freight are controlled separately."
                  : events
                    ? "Sales, reversals and item quantities follow their activity date in Central Time."
                    : "Latest captured order values, grouped by the date placed in Central Time. Item sales are estimates."}
              </dd>
            </div>
            <div>
              <dt>Orders &amp; average order value</dt>
              <dd>
                {data?.filters.dateBasis === "invoice"
                  ? `Orders count on their reporting date. Test orders are excluded. ${AVERAGE_ORDER_VALUE_DESCRIPTION}`
                  : events
                    ? `Orders count when placed, including cancelled orders; test orders are excluded. ${AVERAGE_ORDER_VALUE_DESCRIPTION}`
                    : "Orders count when placed. Average order value is unavailable without initial order history."}
              </dd>
            </div>
            <div>
              <dt>Comparison dates</dt>
              <dd>
                {data?.filters.fiscalPeriod
                  ? "Fiscal comparisons use the brand’s DSR calendar. Completed periods compare with the complete matching period last year (or previous fiscal period); open periods compare the same elapsed days, capped at the comparison period’s end."
                  : "Custom ranges use calendar dates one year earlier, or the preceding equal-length range. Choose a fiscal period for fiscal comparisons."}
              </dd>
            </div>
            {data?.filters.dateBasis === "invoice" && (
              <div>
                <dt>Invoice date coverage</dt>
                <dd>
                  {data.coverage.invoiceDateFallbackOrders ?? 0} orders in this
                  selection use a fallback date. New invoice dates need to be
                  imported when available.
                </dd>
              </div>
            )}
            <div>
              <dt>Payment</dt>
              <dd>
                Uses the current payment status. All includes paid and unpaid
                orders.
              </dd>
            </div>
            {data?.filters.invoiceValues && (
              <div>
                <dt>Workbook exclusions</dt>
                <dd>
                  Reviewed historical orders absent from the workbook are
                  excluded in Invoice values, including order counts and
                  details. Turn it off to see all captured Shopify orders.
                  Future orders are not automatically excluded.
                </dd>
              </div>
            )}
          </dl>
          {(comparisonAvailable === false ||
            unknownSources ||
            (data && !data.capabilities.sourceFiltering) ||
            (data && data.filters.start < "2024-01-01")) && (
            <div className={styles.infoNotes}>
              {comparisonAvailable === false && (
                <p>Some comparison data is unavailable for these dates.</p>
              )}
              {(unknownSources ||
                (data && !data.capabilities.sourceFiltering)) && (
                <p>
                  Orders without source labels count in All, but cannot be
                  assigned to an order type.
                </p>
              )}
              {data && data.filters.start < "2024-01-01" && (
                <p>History before January 2024 is incomplete.</p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
