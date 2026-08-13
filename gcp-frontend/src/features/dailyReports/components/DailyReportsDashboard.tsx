import { useRouter } from "next/router";
import React, { useEffect, useMemo, useState } from "react";
import { Alert, Button, ButtonGroup } from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";
import { DunnDailyReportsDashboard } from "@/src/features/dunnDailyReports";
import { RustyPlumDailySalesDashboard } from "@/src/features/rustyPlumDailySales";
import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";

export type DailyReportBrand = "rusty_taco" | "dunn_brothers";

type DailyReportsDashboardProps = {
  initialBrand?: DailyReportBrand;
};

function queryBrand(
  value: string | string[] | undefined,
): DailyReportBrand | null {
  const normalized = Array.isArray(value) ? value[0] : value;
  return normalized === "rusty_taco" || normalized === "dunn_brothers"
    ? normalized
    : null;
}

export default function DailyReportsDashboard({
  initialBrand = "rusty_taco",
}: DailyReportsDashboardProps) {
  const router = useRouter();
  const { checking, capabilities } = useRequireAuth({
    redirectIfNoBrand: false,
  });
  const availableBrands = useMemo<DailyReportBrand[]>(() => {
    const brands: DailyReportBrand[] = [];
    if (capabilities.includes("rusty.plum.admin")) brands.push("rusty_taco");
    if (capabilities.includes("dunn.plum.admin")) brands.push("dunn_brothers");
    return brands;
  }, [capabilities]);
  const [brand, setBrand] = useState<DailyReportBrand>(initialBrand);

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
          {availableBrands.includes("rusty_taco") ? (
            <Button
              variant={brand === "rusty_taco" ? "primary" : "outline-secondary"}
              onClick={() => selectBrand("rusty_taco")}
            >
              Rusty Taco
            </Button>
          ) : null}
          {availableBrands.includes("dunn_brothers") ? (
            <Button
              variant={
                brand === "dunn_brothers" ? "primary" : "outline-secondary"
              }
              onClick={() => selectBrand("dunn_brothers")}
            >
              Dunn Brothers
            </Button>
          ) : null}
        </ButtonGroup>
      </div>

      {availableBrands.length === 0 ? (
        <Alert variant="warning">
          You do not have access to daily reports.
        </Alert>
      ) : brand === "dunn_brothers" ? (
        <DunnDailyReportsDashboard embedded />
      ) : (
        <RustyPlumDailySalesDashboard embedded />
      )}
    </>
  );
}
