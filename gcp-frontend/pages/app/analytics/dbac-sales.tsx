import Head from "next/head";
import { DbacSalesDashboard } from "@/src/features/dbacSales/DbacSalesDashboard";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

function DbacSalesPage() {
  return (
    <>
      <Head>
        <title>DBAC sales · Gala Capital Partners</title>
      </Head>
      <DbacSalesDashboard />
    </>
  );
}

export default createAuthenticatedPage(DbacSalesPage, {
  moduleId: "dbac-sales",
  moduleBrand: "dunn_brothers",
  auth: { requiredCapability: "analytics.read" },
  displayName: "DbacSalesPage",
});
