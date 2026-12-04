import { useState } from "react";
import ItemSalesDashboard from "@/src/features/itemSales/ItemSalesDashboard";
import {
  isItemSalesBrand,
  type ItemSalesBrand,
} from "@/src/features/itemSales/brands";
import { setSelectedBrand } from "@/src/lib/auth/brandSelection";
import { useRequireAnalyticsModule } from "@/src/lib/auth/useRequireAnalyticsModule";
import type { AppPageComponent } from "@/src/lib/pages/createAuthenticatedPage";

const ItemSalesPage: AppPageComponent = () => {
  const [brandOverride, setBrandOverride] = useState<ItemSalesBrand>();
  const { checking, moduleAccess } = useRequireAnalyticsModule("item-sales", {
    brandOverride,
    requiredCapability: "analytics.read",
    unauthorizedRedirect: "/app/analytics",
  });
  const brand = moduleAccess.activeBrand;
  if (checking || !isItemSalesBrand(brand)) return null;

  // A brand change gets a fresh workspace; groups, drafts, catalog results and
  // in-flight requests from the old brand cannot populate the new selection.
  return (
    <ItemSalesDashboard
      key={brand}
      brand={brand}
      availableBrands={moduleAccess.availableBrands.filter(isItemSalesBrand)}
      onBrandChange={(nextBrand) => {
        if (!moduleAccess.availableBrands.includes(nextBrand)) return;
        setSelectedBrand(nextBrand);
        setBrandOverride(nextBrand);
      }}
    />
  );
};

ItemSalesPage.displayName = "ItemSalesPage";
ItemSalesPage.layout = "ContentLayout";
export default ItemSalesPage;
