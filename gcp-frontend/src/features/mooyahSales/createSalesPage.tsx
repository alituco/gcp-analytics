import { useRouter } from "next/router";
import { useEffect, type ComponentType } from "react";
import {
  isAnalyticsBrand,
  type AnalyticsBrand,
} from "@/src/lib/api/analyticsBrands";
import { AuthenticatedUserContext } from "@/src/lib/auth/AuthenticatedUserContext";
import { setSelectedBrand } from "@/src/lib/auth/brandSelection";
import { useRequireAnalyticsModule } from "@/src/lib/auth/useRequireAnalyticsModule";
import type { AppPageComponent } from "@/src/lib/pages/createAuthenticatedPage";
import MooyahSalesReport from "./MooyahSalesReport";
import type { SalesGrain } from "./report";

export type SalesBrandControls = {
  brands: AnalyticsBrand[];
  onBrandChange: (brand: AnalyticsBrand) => void;
};

export type ExistingSalesProps = SalesBrandControls & {
  brand: Exclude<AnalyticsBrand, "mooyah">;
};

export function createSalesPage(
  grain: SalesGrain,
  ExistingReport: ComponentType<ExistingSalesProps>,
): AppPageComponent {
  const Page: AppPageComponent = () => {
    const router = useRouter();
    const requested = router.query.brand;
    const auth = useRequireAnalyticsModule(`${grain}-sales`, {
      brandOverride: isAnalyticsBrand(requested) ? requested : undefined,
    });
    const { activeBrand, availableBrands } = auth.moduleAccess;
    useEffect(() => {
      if (
        router.isReady &&
        !auth.checking &&
        auth.moduleAccess.allowed &&
        isAnalyticsBrand(requested)
      ) {
        setSelectedBrand(requested);
      }
    }, [router.isReady, auth.checking, auth.moduleAccess.allowed, requested]);
    if (!router.isReady || auth.checking || !isAnalyticsBrand(activeBrand))
      return null;

    function onBrandChange(brand: AnalyticsBrand) {
      if (!availableBrands.includes(brand)) return;
      setSelectedBrand(brand);
      void router.replace(
        { pathname: router.pathname, query: { ...router.query, brand } },
        undefined,
        { shallow: true },
      );
    }
    const controls = { brands: availableBrands, onBrandChange };
    return (
      <AuthenticatedUserContext.Provider value={auth.user}>
        {activeBrand === "mooyah" ? (
          <MooyahSalesReport key={auth.user?.id} grain={grain} {...controls} />
        ) : (
          <ExistingReport
            key={auth.user?.id}
            brand={activeBrand}
            {...controls}
          />
        )}
      </AuthenticatedUserContext.Provider>
    );
  };
  Page.layout = "ContentLayout";
  Page.displayName = ExistingReport.displayName || ExistingReport.name;
  return Page;
}
