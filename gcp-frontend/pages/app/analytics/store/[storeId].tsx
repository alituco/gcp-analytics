import { useRouter } from "next/router";
import { useState, useEffect } from "react";
import { useRequireAnalyticsModule } from "@/src/lib/auth/useRequireAnalyticsModule";
import { fetchStoreWeeklyHistory } from "@/src/features/weeklySales/api/weeklySalesApi";
import StoreDashboard from "@/src/features/weeklySales/components/StoreDashboard";
import type { Store } from "@/src/features/weeklySales/types";
import {
  fetchCateringGeocoded,
  type CateringDeliveryPin,
} from "@/src/features/cateringDashboard/api/cateringApi";
import { Card, Spinner } from "react-bootstrap";
import Link from "next/link";
import {
  isAnalyticsBrand,
  type AnalyticsBrand,
} from "@/src/lib/api/analyticsBrands";

const StoreDashboardPage = () => {
  const router = useRouter();
  const { storeId } = router.query;
  const brandKey: AnalyticsBrand = isAnalyticsBrand(router.query.brand)
    ? router.query.brand
    : "rusty_taco";
  const { checking } = useRequireAnalyticsModule("weekly-sales", {
    brandOverride: brandKey,
  });

  const [store, setStore] = useState<Store | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deliveries, setDeliveries] = useState<CateringDeliveryPin[]>([]);

  useEffect(() => {
    if (checking || !storeId || typeof storeId !== "string") return;
    setLoading(true);
    setError(null);
    fetchStoreWeeklyHistory(brandKey, storeId, 12)
      .then((resp) => {
        // DunnWeeklyStore is structurally compatible with Store
        setStore(resp.store as Store);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : "Failed to load store");
      })
      .finally(() => setLoading(false));
  }, [checking, brandKey, storeId]);

  // Fetch geocoded delivery pins once (lazy — doesn't block page render)
  useEffect(() => {
    if (checking || brandKey !== "rusty_taco") {
      setDeliveries([]);
      return;
    }
    fetchCateringGeocoded()
      .then(setDeliveries)
      .catch(() => {
        /* silently degrade — map shows without delivery pins */
      });
  }, [checking, brandKey]);

  if (checking) return null;

  if (loading || (!store && !error)) {
    return (
      <Card className="custom-card">
        <Card.Body
          className="d-flex justify-content-center align-items-center"
          style={{ minHeight: 300 }}
        >
          <Spinner animation="border" variant="primary" />
        </Card.Body>
      </Card>
    );
  }

  if (error || !store) {
    return (
      <Card className="custom-card">
        <Card.Body className="text-center py-5">
          <i className="ri-store-2-line fs-1 text-muted mb-3 d-block"></i>
          <h4 className="text-muted mb-3">
            {error ? "Error Loading Store" : "Store Not Found"}
          </h4>
          <p className="text-muted mb-4">
            {error ?? `The store with ID "${storeId}" could not be found.`}
          </p>
          <Link
            href={`/app/analytics/weekly-sales?brand=${brandKey}`}
            className="btn btn-primary"
          >
            Back to Weekly Sales
          </Link>
        </Card.Body>
      </Card>
    );
  }

  return (
    <StoreDashboard store={store} brandKey={brandKey} deliveries={deliveries} />
  );
};

StoreDashboardPage.layout = "ContentLayout";
export default StoreDashboardPage;
