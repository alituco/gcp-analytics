import { MomosDashboard } from "@/src/features/momosDashboard";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";

const MomosPage = () => {
  const { checking } = useRequireAuth();
  if (checking) return null;

  return <MomosDashboard />;
};

MomosPage.layout = "ContentLayout";
export default MomosPage;
