import { useRouter } from "next/router";
import React, {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import Seo from "@/shared/layouts-components/seo/seo";
import { ApiError } from "@/src/lib/api/client";

import {
  buildHistoricalChecksDefaultFilters,
  getHistoricalCheck,
  HISTORICAL_CHECKS_PAGE_SIZE,
  listHistoricalCheckStores,
  listHistoricalChecks,
  summarizeHistoricalChecks,
  validateHistoricalChecksFilters,
} from "../api/dunnHistoricalChecksApi";
import type {
  HistoricalCheckDetail,
  HistoricalCheckMoney,
  HistoricalCheckStore,
  HistoricalCheckTotals,
  HistoricalChecksFilters,
  HistoricalChecksListResponse,
} from "../api/types";
import styles from "./DunnHistoricalChecksViewer.module.css";

const USD = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const DATE = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

function queryValue(value: string | string[] | undefined): string | null {
  const raw = Array.isArray(value) ? value[0] : value;
  const normalized = String(raw ?? "").trim();
  return normalized || null;
}

function hasValue(value: unknown): boolean {
  return value !== null && value !== undefined && value !== "";
}

function formatMoney(value: HistoricalCheckMoney): string {
  if (!hasValue(value)) return "—";
  const amount = Number(value);
  return Number.isFinite(amount) ? USD.format(amount) : String(value);
}

function formatDate(value: string | null): string {
  if (!value) return "—";
  const parsed = new Date(`${value.slice(0, 10)}T12:00:00.000Z`);
  return Number.isNaN(parsed.getTime()) ? value : DATE.format(parsed);
}

function errorMessage(error: unknown, fallback: string): string {
  if (!(error instanceof ApiError)) {
    return error instanceof Error ? error.message : fallback;
  }
  if (error.bodyText) {
    try {
      const parsed = JSON.parse(error.bodyText) as { detail?: unknown };
      if (parsed.detail) return String(parsed.detail);
    } catch {
      // The generic fallback below intentionally avoids displaying raw HTML.
    }
  }
  return fallback;
}

function ListSkeleton() {
  return (
    <div className={styles.skeletonTable} aria-label="Loading checks">
      <div className={styles.skeletonHeader} />
      {Array.from({ length: 9 }).map((_, index) => (
        <div className={styles.skeletonRow} key={index}>
          <span />
          <span />
          <span />
          <span />
        </div>
      ))}
    </div>
  );
}

function ReceiptModalSkeleton() {
  return (
    <div className={styles.modalSkeleton} aria-label="Loading receipt">
      {Array.from({ length: 12 }).map((_, index) => (
        <span key={index} />
      ))}
    </div>
  );
}

function ErrorState({
  title,
  message,
  onRetry,
  onBack,
}: {
  title: string;
  message: string;
  onRetry: () => void;
  onBack?: () => void;
}) {
  return (
    <div className={styles.errorState} role="alert">
      <i className="ri-error-warning-line" aria-hidden="true" />
      <h2>{title}</h2>
      <p>{message}</p>
      <div>
        {onBack ? (
          <button
            type="button"
            className={styles.secondaryButton}
            onClick={onBack}
          >
            Back to checks
          </button>
        ) : null}
        <button
          type="button"
          className={styles.primaryButton}
          onClick={onRetry}
        >
          Try again
        </button>
      </div>
    </div>
  );
}

function TotalsSummary({
  totals,
  loading,
  error,
  onRetry,
}: {
  totals: HistoricalCheckTotals | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}) {
  const metrics = totals
    ? [
        { label: "Gross sales", value: totals.grossSalesAmount },
        { label: "Discounts", value: totals.discountAmount },
        {
          label: "Net sales",
          value: totals.netSalesAmount,
          emphasized: true,
        },
        { label: "Tax", value: totals.taxAmount },
        { label: "Service charges", value: totals.serviceChargeAmount },
        { label: "Tips", value: totals.tipAmount },
        { label: "Amount due", value: totals.amountDue },
        { label: "Amount paid", value: totals.amountPaid },
      ]
    : [];

  return (
    <section className={styles.summarySection} aria-labelledby="summary-title">
      <div className={styles.summaryHeader}>
        <div>
          <h2 id="summary-title">Selected period</h2>
          <p>Totals include every check matching the filters.</p>
        </div>
        {!loading && totals ? (
          <span>
            {totals.checkCount.toLocaleString()} checks ·{" "}
            {totals.itemCount.toLocaleString()} items
          </span>
        ) : null}
      </div>

      {loading ? (
        <div className={styles.summarySkeleton} aria-label="Loading totals">
          {Array.from({ length: 8 }).map((_, index) => (
            <span key={index} />
          ))}
        </div>
      ) : error ? (
        <div className={styles.summaryError} role="alert">
          <span>Totals could not be loaded.</span>
          <button type="button" onClick={onRetry}>
            Try again
          </button>
        </div>
      ) : (
        <div className={styles.summaryGrid}>
          {metrics.map((metric) => (
            <div
              className={metric.emphasized ? styles.summaryEmphasized : ""}
              key={metric.label}
            >
              <span>{metric.label}</span>
              <strong>{formatMoney(metric.value)}</strong>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function ReceiptModal({
  check,
  loading,
  error,
  onClose,
  onRetry,
}: {
  check: HistoricalCheckDetail | null;
  loading: boolean;
  error: string | null;
  onClose: () => void;
  onRetry: () => void;
}) {
  const closeButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeButton.current?.focus();
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [onClose]);

  return (
    <div
      className={styles.modalBackdrop}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        className={styles.receiptModal}
        role="dialog"
        aria-modal="true"
        aria-labelledby="receipt-modal-title"
      >
        <header>
          <h2 id="receipt-modal-title">Receipt</h2>
          <button
            ref={closeButton}
            type="button"
            aria-label="Close receipt"
            onClick={onClose}
          >
            <i className="ri-close-line" aria-hidden="true" />
          </button>
        </header>
        {loading ? (
          <ReceiptModalSkeleton />
        ) : error ? (
          <div className={styles.modalMessage} role="alert">
            <strong>Could not load this receipt</strong>
            <button type="button" onClick={onRetry}>
              Try again
            </button>
          </div>
        ) : check?.receipt?.receiptText ? (
          <div className={styles.receiptTextPanel}>
            <pre>{check.receipt.receiptText}</pre>
          </div>
        ) : (
          <div className={styles.modalMessage}>
            <strong>Receipt unavailable</strong>
            <span>No source receipt was stored for this check.</span>
          </div>
        )}
      </section>
    </div>
  );
}

function ChecksTable({
  data,
  loading,
  onOpenCheck,
}: {
  data: HistoricalChecksListResponse | null;
  loading: boolean;
  onOpenCheck: (historicalCheckId: string) => void;
}) {
  if (loading) return <ListSkeleton />;
  const checks = data?.checks ?? [];
  if (checks.length === 0) {
    return (
      <div className={styles.emptyState}>
        <i className="ri-search-line" aria-hidden="true" />
        <strong>No checks found</strong>
        <span>Try a different store, date range, or check ID.</span>
      </div>
    );
  }

  return (
    <div className={styles.tableScroll}>
      <table className={styles.checksTable}>
        <thead>
          <tr>
            <th scope="col">Business date</th>
            <th scope="col">Store</th>
            <th scope="col">Check</th>
            <th scope="col">Net sales</th>
            <th scope="col">Tax</th>
            <th scope="col">Amount paid</th>
          </tr>
        </thead>
        <tbody>
          {checks.map((check) => (
            <tr key={check.historicalCheckId}>
              <td data-label="Business date">
                {formatDate(check.businessDate)}
              </td>
              <td data-label="Store">
                <strong>{check.storeName || `Store ${check.storeKey}`}</strong>
                <small>#{check.storeKey}</small>
              </td>
              <td data-label="Check">
                <button
                  type="button"
                  className={styles.checkLink}
                  onClick={() => onOpenCheck(check.historicalCheckId)}
                >
                  <strong>
                    #
                    {check.checkNumber ||
                      check.referenceNumber ||
                      check.checkId}
                  </strong>
                  {(check.checkNumber || check.referenceNumber) &&
                  (check.checkNumber || check.referenceNumber) !==
                    check.checkId ? (
                    <small>ID {check.checkId}</small>
                  ) : null}
                </button>
              </td>
              <td data-label="Net sales" className={styles.moneyCell}>
                {formatMoney(check.netSalesAmount)}
              </td>
              <td data-label="Tax" className={styles.moneyCell}>
                {formatMoney(check.taxAmount)}
              </td>
              <td data-label="Amount paid" className={styles.totalCell}>
                {formatMoney(check.amountPaid)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function DunnHistoricalChecksViewer() {
  const router = useRouter();
  const selectedHistoricalCheckId = router.isReady
    ? queryValue(router.query.historicalCheckId)
    : null;
  const initialFilters = useMemo(buildHistoricalChecksDefaultFilters, []);
  const [draftFilters, setDraftFilters] =
    useState<HistoricalChecksFilters>(initialFilters);
  const [appliedFilters, setAppliedFilters] =
    useState<HistoricalChecksFilters>(initialFilters);
  const [filterError, setFilterError] = useState<string | null>(null);
  const [data, setData] = useState<HistoricalChecksListResponse | null>(null);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [listReloadKey, setListReloadKey] = useState(0);
  const [cursor, setCursor] = useState<string | null>(null);
  const [cursorHistory, setCursorHistory] = useState<Array<string | null>>([]);
  const [stores, setStores] = useState<HistoricalCheckStore[]>([]);
  const [storesLoading, setStoresLoading] = useState(true);
  const [storesError, setStoresError] = useState(false);
  const [availableStartDate, setAvailableStartDate] = useState<string | null>(
    null,
  );
  const [availableEndDate, setAvailableEndDate] = useState<string | null>(null);
  const [metadataReady, setMetadataReady] = useState(false);
  const [summary, setSummary] = useState<HistoricalCheckTotals | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(true);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [summaryReloadKey, setSummaryReloadKey] = useState(0);

  const [detail, setDetail] = useState<HistoricalCheckDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailReloadKey, setDetailReloadKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setStoresLoading(true);
    setStoresError(false);
    void listHistoricalCheckStores(controller.signal)
      .then((response) => {
        setStores(response.stores);
        const filters = buildHistoricalChecksDefaultFilters(
          response.availability,
        );
        setAvailableStartDate(response.availability.startDate);
        setAvailableEndDate(response.availability.endDate);
        setDraftFilters(filters);
        setAppliedFilters(filters);
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") {
          return;
        }
        setStores([]);
        setStoresError(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setStoresLoading(false);
          setMetadataReady(true);
        }
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!metadataReady) return;
    const controller = new AbortController();
    setListLoading(true);
    setListError(null);
    void listHistoricalChecks(
      {
        filters: appliedFilters,
        cursor,
        limit: HISTORICAL_CHECKS_PAGE_SIZE,
      },
      controller.signal,
    )
      .then((response) => setData(response))
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError")
          return;
        setData(null);
        setListError(
          errorMessage(error, "Historical checks could not be loaded."),
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setListLoading(false);
      });
    return () => controller.abort();
  }, [appliedFilters, cursor, listReloadKey, metadataReady]);

  useEffect(() => {
    if (!metadataReady) return;
    const controller = new AbortController();
    setSummaryLoading(true);
    setSummaryError(null);
    void summarizeHistoricalChecks(appliedFilters, controller.signal)
      .then((response) => setSummary(response.totals))
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") {
          return;
        }
        setSummary(null);
        setSummaryError(
          errorMessage(error, "Historical check totals could not be loaded."),
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setSummaryLoading(false);
      });
    return () => controller.abort();
  }, [appliedFilters, metadataReady, summaryReloadKey]);

  useEffect(() => {
    if (!router.isReady || !selectedHistoricalCheckId) {
      setDetail(null);
      setDetailError(null);
      setDetailLoading(false);
      return;
    }
    const controller = new AbortController();
    setDetail(null);
    setDetailLoading(true);
    setDetailError(null);
    void getHistoricalCheck(
      { historicalCheckId: selectedHistoricalCheckId },
      controller.signal,
    )
      .then((response) => setDetail(response.check))
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError")
          return;
        setDetailError(
          errorMessage(error, "This historical check could not be loaded."),
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setDetailLoading(false);
      });
    return () => controller.abort();
  }, [detailReloadKey, router.isReady, selectedHistoricalCheckId]);

  const setDraft = (field: keyof HistoricalChecksFilters, value: string) => {
    setDraftFilters((current) => ({ ...current, [field]: value }));
  };

  const applyFilters = (event: React.FormEvent) => {
    event.preventDefault();
    const normalized = {
      ...draftFilters,
      storeId: draftFilters.storeId.trim(),
      checkId: draftFilters.checkId.trim(),
    };
    const validation = validateHistoricalChecksFilters(normalized);
    setFilterError(validation);
    if (validation) return;
    setCursor(null);
    setCursorHistory([]);
    setAppliedFilters(normalized);
    setListReloadKey((value) => value + 1);
  };

  const clearFilters = () => {
    const defaults = buildHistoricalChecksDefaultFilters({
      startDate: availableStartDate,
      endDate: availableEndDate,
    });
    setDraftFilters(defaults);
    setAppliedFilters(defaults);
    setFilterError(null);
    setCursor(null);
    setCursorHistory([]);
    setListReloadKey((value) => value + 1);
  };

  const openCheck = useCallback(
    (historicalCheckId: string) => {
      void router.push(
        { pathname: router.pathname, query: { historicalCheckId } },
        undefined,
        { shallow: true },
      );
    },
    [router],
  );

  const closeCheck = useCallback(() => {
    void router.push(router.pathname, undefined, { shallow: true });
  }, [router]);

  const nextPage = () => {
    if (!data?.page.nextCursor) return;
    setCursorHistory((history) => [...history, cursor]);
    setCursor(data.page.nextCursor);
  };

  const previousPage = () => {
    if (cursorHistory.length === 0) return;
    const previousCursor = cursorHistory[cursorHistory.length - 1] ?? null;
    setCursorHistory((history) => history.slice(0, -1));
    setCursor(previousCursor);
  };

  const shown = data?.checks.length ?? 0;

  return (
    <Fragment>
      <Seo title="Dunn Brothers Historical Checks" />
      <div className={styles.shell}>
        <main className={styles.listView}>
          <header className={styles.pageHeader}>
            <div>
              <p>Dunn Brothers</p>
              <h1>Historical checks</h1>
              <span>Search checks and click one to open its receipt.</span>
            </div>
          </header>

          <form className={styles.filters} onSubmit={applyFilters}>
            <div className={styles.filterGrid}>
              <label>
                <span>Start date</span>
                <input
                  type="date"
                  value={draftFilters.startDate}
                  min={availableStartDate ?? undefined}
                  max={availableEndDate ?? undefined}
                  onChange={(event) =>
                    setDraft("startDate", event.target.value)
                  }
                />
              </label>
              <label>
                <span>End date</span>
                <input
                  type="date"
                  value={draftFilters.endDate}
                  min={
                    draftFilters.startDate || availableStartDate || undefined
                  }
                  max={availableEndDate ?? undefined}
                  onChange={(event) => setDraft("endDate", event.target.value)}
                />
              </label>
              <label>
                <span>Store</span>
                <select
                  value={draftFilters.storeId}
                  onChange={(event) => setDraft("storeId", event.target.value)}
                  disabled={storesLoading}
                >
                  <option value="">
                    {storesLoading
                      ? "Loading stores…"
                      : "All accessible stores"}
                  </option>
                  {stores.map((store) => (
                    <option value={store.storeId} key={store.storeId}>
                      {store.name} (#{store.storeKey})
                      {store.isActive ? "" : " (closed)"}
                    </option>
                  ))}
                </select>
                {storesError ? (
                  <small className={styles.filterMessage} role="status">
                    Store choices unavailable; all-store search still works.
                  </small>
                ) : null}
              </label>
              <label>
                <span>Check ID</span>
                <input
                  type="search"
                  value={draftFilters.checkId}
                  placeholder="ID, reference, or number"
                  autoComplete="off"
                  onChange={(event) => setDraft("checkId", event.target.value)}
                />
              </label>
            </div>
            <div className={styles.filterActions}>
              {filterError ? (
                <p role="alert">
                  <i className="ri-error-warning-line" aria-hidden="true" />
                  {filterError}
                </p>
              ) : (
                <span />
              )}
              <div>
                <button
                  type="button"
                  className={styles.secondaryButton}
                  onClick={clearFilters}
                  disabled={listLoading}
                >
                  Reset
                </button>
                <button
                  type="submit"
                  className={styles.primaryButton}
                  disabled={listLoading}
                >
                  <i className="ri-search-line" aria-hidden="true" />
                  Search
                </button>
              </div>
            </div>
          </form>

          <TotalsSummary
            totals={summary}
            loading={summaryLoading}
            error={summaryError}
            onRetry={() => setSummaryReloadKey((value) => value + 1)}
          />

          <section
            className={styles.resultsCard}
            aria-labelledby="results-title"
          >
            <div className={styles.resultsHeader}>
              <div>
                <h2 id="results-title">Checks</h2>
                <p>
                  {listLoading
                    ? "Loading checks…"
                    : `${shown.toLocaleString()} checks on page ${cursorHistory.length + 1}`}
                </p>
              </div>
              <span>{HISTORICAL_CHECKS_PAGE_SIZE} per page</span>
            </div>

            {listError ? (
              <ErrorState
                title="Could not load checks"
                message={listError}
                onRetry={() => setListReloadKey((value) => value + 1)}
              />
            ) : (
              <ChecksTable
                data={data}
                loading={listLoading}
                onOpenCheck={openCheck}
              />
            )}

            {!listError && !listLoading && shown > 0 ? (
              <nav
                className={styles.pagination}
                aria-label="Check results pages"
              >
                <button
                  type="button"
                  onClick={previousPage}
                  disabled={cursorHistory.length === 0}
                >
                  <i className="ri-arrow-left-line" aria-hidden="true" />
                  Previous
                </button>
                <span>Page {cursorHistory.length + 1}</span>
                <button
                  type="button"
                  onClick={nextPage}
                  disabled={!data?.page.hasMore || !data.page.nextCursor}
                >
                  Next
                  <i className="ri-arrow-right-line" aria-hidden="true" />
                </button>
              </nav>
            ) : null}
          </section>
        </main>
      </div>
      {router.isReady && selectedHistoricalCheckId ? (
        <ReceiptModal
          check={detail}
          loading={detailLoading || (!detail && !detailError)}
          error={detailError}
          onClose={closeCheck}
          onRetry={() => setDetailReloadKey((value) => value + 1)}
        />
      ) : null}
    </Fragment>
  );
}
