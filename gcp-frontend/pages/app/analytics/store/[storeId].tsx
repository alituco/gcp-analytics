import { useRouter } from "next/router";
import { useMemo } from "react";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";
import { allStores } from "@/src/features/weeklySales/data/placeholderData";
import StoreDashboard from "@/src/features/weeklySales/components/StoreDashboard";
import { Card } from "react-bootstrap";
import Link from "next/link";

const StoreDashboardPage = () => {
  const { checking } = useRequireAuth();
  const router = useRouter();
  const { storeId } = router.query;

  const store = useMemo(() => {
    if (!storeId || typeof storeId !== "string") return null;
    return allStores.find((s) => s.storeId === storeId);
  }, [storeId]);

  if (checking) return null;

  if (!store) {
    return (
      <Card className="custom-card">
        <Card.Body className="text-center py-5">
          <i className="ri-store-2-line fs-1 text-muted mb-3 d-block"></i>
          <h4 className="text-muted mb-3">Store Not Found</h4>
          <p className="text-muted mb-4">
            The store with ID &quot;{storeId}&quot; could not be found.
          </p>
          <Link href="/app/analytics/weekly-sales" className="btn btn-primary">
            Back to Weekly Sales
          </Link>
        </Card.Body>
      </Card>
    );
  }

  return <StoreDashboard store={store} />;
};

StoreDashboardPage.layout = "ContentLayout";
export default StoreDashboardPage;
