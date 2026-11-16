import { useState } from "react";
import ItemSalesDashboard from "@/src/features/itemSales/ItemSalesDashboard";
import ReadOnlyItemSales from "@/src/features/itemSales/ReadOnlyItemSales";
import { Form } from "react-bootstrap";
import type { ItemSalesBrand } from "@/src/features/itemSales/brands";
import { setSelectedBrand } from "@/src/lib/auth/brandSelection";
import { useRequireAnalyticsModule } from "@/src/lib/auth/useRequireAnalyticsModule";
import type { AppPageComponent } from "@/src/lib/pages/createAuthenticatedPage";

const ItemSalesPage: AppPageComponent = () => {
  const [brandOverride, setBrandOverride] = useState<ItemSalesBrand>();
  const { user, checking, moduleAccess } = useRequireAnalyticsModule(
    "item-sales",
    {
      brandOverride,
      requiredCapability: "analytics.read",
      unauthorizedRedirect: "/app/analytics",
    },
  );
  const brand = moduleAccess.activeBrand;
  if (checking || !brand) return null;
  if (user?.access && user.access.selectedContext !== "platform")
    return (
      <>
        {moduleAccess.availableBrands.length > 1 && (
          <Form.Select
            aria-label="Item sales brand"
            className="mb-3"
            value={brand}
            onChange={(event) => {
              const next = event.target.value as ItemSalesBrand;
              if (moduleAccess.availableBrands.includes(next)) {
                setSelectedBrand(next);
                setBrandOverride(next);
              }
            }}
          >
            {moduleAccess.availableBrands.map((value) => (
              <option key={value} value={value}>
                {value === "rusty_taco" ? "Rusty Taco" : "Dunn Brothers"}
              </option>
            ))}
          </Form.Select>
        )}
        <ReadOnlyItemSales key={brand} brand={brand} />
      </>
    );

  // A brand change gets a fresh workspace; groups, drafts, catalog results and
  // in-flight requests from the old brand cannot populate the new selection.
  return (
    <ItemSalesDashboard
      key={brand}
      brand={brand}
      availableBrands={moduleAccess.availableBrands}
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
