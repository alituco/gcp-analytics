import { WeeklySalesDashboard } from "@/src/features/weeklySales";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";

const WeeklySalesPage = () => {
  const { checking } = useRequireAuth();
  if (checking) return null;

  return <WeeklySalesDashboard />;
};

WeeklySalesPage.layout = "ContentLayout";
export default WeeklySalesPage;
