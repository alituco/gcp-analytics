import Head from "next/head";
import { DbacSalesDashboard } from "@/src/features/dbacSales/DbacSalesDashboard";
import { createAuthenticatedPage } from "@/src/lib/pages/createAuthenticatedPage";

function ShopifySalesPage() {
  return (
    <>
      <Head>
        <title>Shopify Sales · Gala Capital Partners</title>
      </Head>
      <DbacSalesDashboard />
    </>
  );
}

export default createAuthenticatedPage(ShopifySalesPage, {
  moduleId: "dbac-sales",
  moduleBrand: "dunn_brothers",
  auth: { requiredCapability: "analytics.read" },
  displayName: "ShopifySalesPage",
});
