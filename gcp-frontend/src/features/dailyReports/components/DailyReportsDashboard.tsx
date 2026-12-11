import { useRouter } from "next/router";
import React, { useEffect, useMemo, useState } from "react";
import { Alert, Button, ButtonGroup } from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";
import { DunnDailyReportsDashboard } from "@/src/features/dunnDailyReports";
import { RustyPlumDailySalesDashboard } from "@/src/features/rustyPlumDailySales";
import {
  analyticsBrandLabel,
  isAnalyticsBrand,
  type AnalyticsBrand,
} from "@/src/lib/api/analyticsBrands";
import { canManageMooyahComp } from "@/src/lib/auth/moduleAccess";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";
import MooyahCompSettings from "./MooyahCompSettings";

export type DailyReportBrand = AnalyticsBrand;

type DailyReportsDashboardProps = {
  initialBrand?: DailyReportBrand;
};

function queryBrand(
  value: string | string[] | undefined,
): DailyReportBrand | null {
  const normalized = Array.isArray(value) ? value[0] : value;
  return isAnalyticsBrand(normalized) ? normalized : null;
}

export default function DailyReportsDashboard({
  initialBrand = "rusty_taco",
}: DailyReportsDashboardProps) {
  const router = useRouter();
  const { user, checking, capabilities } = useRequireAuth({
    redirectIfNoBrand: false,
  });
  const availableBrands = useMemo<DailyReportBrand[]>(() => {
    const brands: DailyReportBrand[] = [];
    if (capabilities.includes("rusty.plum.admin")) brands.push("rusty_taco");
    if (capabilities.includes("dunn.plum.admin")) brands.push("dunn_brothers");
    if (canManageMooyahComp(user?.access, capabilities)) brands.push("mooyah");
    return brands;
  }, [capabilities, user?.access]);
  const [brand, setBrand] = useState<DailyReportBrand>(
    () => queryBrand(router.query.brand) ?? initialBrand,
  );
  const activeBrand = availableBrands.includes(brand)
    ? brand
    : availableBrands[0];

  useEffect(() => {
    if (checking || availableBrands.length === 0) return;
    const requested = queryBrand(router.query.brand) ?? initialBrand;
    setBrand(
      availableBrands.includes(requested) ? requested : availableBrands[0],
    );
  }, [availableBrands, checking, initialBrand, router.query.brand]);

  const selectBrand = (nextBrand: DailyReportBrand) => {
    if (!availableBrands.includes(nextBrand)) return;
    setBrand(nextBrand);
    void router.replace(
      {
        pathname: "/app/analytics/daily-reports",
        query: { brand: nextBrand },
      },
      undefined,
      { shallow: true, scroll: false },
    );
  };

  if (checking) return null;

  return (
    <>
      <Seo title="Daily Reports" />

      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-3 mb-4">
        <div>
          <h1 className="page-title fw-semibold fs-20 mb-1">Daily Reports</h1>
          <div className="text-muted fs-13">Sales and traffic reporting</div>
        </div>
        <ButtonGroup aria-label="Report brand">
          {availableBrands.map((item) => (
            <Button
              key={item}
              variant={activeBrand === item ? "primary" : "outline-secondary"}
              aria-pressed={activeBrand === item}
              onClick={() => selectBrand(item)}
            >
              {analyticsBrandLabel(item)}
            </Button>
          ))}
        </ButtonGroup>
      </div>

      {!activeBrand ? (
        <Alert variant="warning">
          You do not have access to daily reports.
        </Alert>
      ) : activeBrand === "mooyah" ? (
        <MooyahCompSettings />
      ) : activeBrand === "dunn_brothers" ? (
        <DunnDailyReportsDashboard embedded />
      ) : (
        <RustyPlumDailySalesDashboard embedded />
      )}
    </>
  );
}
