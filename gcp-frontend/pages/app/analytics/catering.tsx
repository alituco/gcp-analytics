import { CateringDashboard } from "@/src/features/cateringDashboard";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";

const CateringPage = () => {
  const { checking } = useRequireAuth();
  if (checking) return null;

  return <CateringDashboard />;
};

CateringPage.layout = "ContentLayout";
export default CateringPage;
