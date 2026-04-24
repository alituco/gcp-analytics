import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";
import AnnualSalesDashboard from "@/src/features/annualSales/AnnualSalesDashboard";

const AnnualSalesPage = () => {
  const { checking } = useRequireAuth();
  if (checking) return null;
  return <AnnualSalesDashboard />;
};

AnnualSalesPage.layout = "ContentLayout";
export default AnnualSalesPage;
