import { FranchiseeDashboard } from "@/src/features/franchiseeDashboard";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";

const FranchiseePage = () => {
  const { checking } = useRequireAuth();
  if (checking) return null;

  return <FranchiseeDashboard />;
};

FranchiseePage.layout = "ContentLayout";
export default FranchiseePage;
