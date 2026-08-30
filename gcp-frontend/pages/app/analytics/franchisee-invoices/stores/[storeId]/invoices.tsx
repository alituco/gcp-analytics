import Link from "next/link";
import { useRouter } from "next/router";
import React, {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { Alert, Badge, Card, Spinner, Table } from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";
import { getInvoiceAdminStore } from "@/src/features/franchiseeInvoices/api/franchiseeInvoicesApi";
import type { InvoiceAdminStoreDetail } from "@/src/features/franchiseeInvoices/api/types";
import { useRequireAnalyticsModule } from "@/src/lib/auth/useRequireAnalyticsModule";

const USD = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function fmtMoney(value: number | null | undefined): string {
  return USD.format(Number.isFinite(value ?? NaN) ? Number(value) : 0);
}

function fmtTimestamp(value: string | null | undefined): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString();
}

function invoiceStatusVariant(status: string): string {
  if (status === "paid") return "success";
  if (status === "sent" || status === "finalized") return "primary";
  if (status === "draft") return "secondary";
  if (status === "failed" || status === "voided") return "danger";
  if (status === "partially_paid") return "warning";
  return "secondary";
}

function StoreInvoiceHistoryPage() {
  const { checking } = useRequireAnalyticsModule("franchisee-invoices", {
    brandOverride: "rusty_taco",
    requiredBrand: "rusty_taco",
    requiredCapability: "rusty.plum.admin",
  });
  const router = useRouter();
  const storeId = useMemo(() => {
    const raw = router.query.storeId;
    const value = Array.isArray(raw) ? raw[0] : raw;
    const parsed = Number.parseInt(String(value ?? ""), 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }, [router.query.storeId]);

  const [store, setStore] = useState<InvoiceAdminStoreDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadStore = useCallback(async () => {
    if (!storeId) return;
    setLoading(true);
    setError(null);
    try {
      const payload = await getInvoiceAdminStore(storeId);
      setStore(payload.store);
    } catch (err) {
      const detail = err instanceof Error ? err.message : "unknown error";
      setError(`Failed to load invoices: ${detail}`);
    } finally {
      setLoading(false);
    }
  }, [storeId]);

  useEffect(() => {
    if (checking || !storeId) return;
    void loadStore();
  }, [checking, loadStore, storeId]);

  if (checking) return null;

  return (
    <Fragment>
      <Seo title="Store Invoice History" />

      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-2 mb-4">
        <div>
          <h1 className="page-title fw-semibold fs-20 mb-1">Invoice History</h1>
          <div className="text-muted fs-13">
            {store
              ? `#${store.storeKey} · ${store.displayName}`
              : "Review past invoices for this store."}
          </div>
        </div>
        <Link
          href="/app/analytics/franchisee-invoices"
          className="btn btn-outline-secondary btn-sm"
        >
          Back to Invoice Admin
        </Link>
      </div>

      {error ? <Alert variant="danger">{error}</Alert> : null}

      <Card className="custom-card">
        <Card.Header className="d-flex align-items-center justify-content-between">
          <div>
            <Card.Title className="mb-0">Past Invoices</Card.Title>
            <div className="text-muted fs-12">
              Invoice line totals for this store only.
            </div>
          </div>
          {store ? <Badge bg="secondary">{store.invoices.length}</Badge> : null}
        </Card.Header>
        <Card.Body>
          {loading ? (
            <div className="text-center text-muted py-5">
              <Spinner animation="border" size="sm" className="me-2" />
              Loading invoices...
            </div>
          ) : !store ? (
            <Alert variant="warning">Store not found.</Alert>
          ) : (
            <div className="table-responsive">
              <Table bordered hover size="sm" className="mb-0 align-middle">
                <thead>
                  <tr>
                    <th>Invoice</th>
                    <th>Period</th>
                    <th>Status</th>
                    <th>Sent</th>
                    <th>Net Sales</th>
                    <th>Royalty</th>
                    <th>Ad Fund</th>
                    <th>Adjustments</th>
                    <th>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {store.invoices.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="text-center text-muted py-4">
                        No invoices generated for this store yet.
                      </td>
                    </tr>
                  ) : (
                    store.invoices.map((invoice) => (
                      <tr key={invoice.invoiceId}>
                        <td>
                          <Link
                            href={`/app/analytics/franchisee-invoices/invoices/${invoice.invoiceId}`}
                          >
                            {invoice.invoiceNumber}
                          </Link>
                        </td>
                        <td>
                          {invoice.periodStart} → {invoice.periodEnd}
                        </td>
                        <td>
                          <Badge bg={invoiceStatusVariant(invoice.status)}>
                            {invoice.status}
                          </Badge>
                        </td>
                        <td>{fmtTimestamp(invoice.sentAt)}</td>
                        <td>{fmtMoney(invoice.netSalesBasis)}</td>
                        <td>{fmtMoney(invoice.royaltyAmount)}</td>
                        <td>{fmtMoney(invoice.adFundAmount)}</td>
                        <td>{fmtMoney(invoice.adjustmentAmount)}</td>
                        <td>{fmtMoney(invoice.totalAmount)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </Table>
            </div>
          )}
        </Card.Body>
      </Card>
    </Fragment>
  );
}

StoreInvoiceHistoryPage.layout = "ContentLayout";

export default StoreInvoiceHistoryPage;
