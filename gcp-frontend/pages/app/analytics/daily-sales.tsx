import { DailySalesDashboard } from "@/src/features/dailySales";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";

const DailySalesPage = () => {
  const { checking } = useRequireAuth();
  if (checking) return null;

  return <DailySalesDashboard />;
};

DailySalesPage.layout = "ContentLayout";
export default DailySalesPage;
