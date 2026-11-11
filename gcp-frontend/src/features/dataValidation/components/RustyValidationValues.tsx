import React from "react";
import type {
  RustyDataValidationResponse,
  ValidationMetric,
} from "../api/types";
import { validationSalesPresentation } from "../rustyValidationPresentation";

export function RustyValidationSalesValue({
  metric,
  captionClassName,
}: {
  metric: ValidationMetric;
  captionClassName?: string;
}) {
  const presentation = validationSalesPresentation(metric);
  return (
    <>
      <span>{presentation.value}</span>
      <span className={captionClassName ?? "d-block text-muted fs-12"}>
        {presentation.caption}
      </span>
    </>
  );
}

export function RustyValidationFreshness({
  report,
}: {
  report: Pick<RustyDataValidationResponse, "freshness" | "materializedAtUtc">;
}) {
  const freshness = report.freshness;
  return (
    <div
      className={`alert alert-${freshness.stale ? "warning" : "light"}`}
      role="status"
    >
      <strong>
        {freshness.stale
          ? "Validation data is stale or incomplete"
          : "Validation publication"}
      </strong>
      <div>
        Latest fully covered date:{" "}
        {freshness.materializedThroughDate ?? "Unavailable"}. Target:{" "}
        {freshness.targetThroughDate}. Published:{" "}
        {report.materializedAtUtc
          ? new Date(report.materializedAtUtc).toLocaleString()
          : "Unavailable"}
        .
      </div>
      {freshness.stale ? (
        <div>
          {freshness.missingStoreDays} active store-day comparisons are missing
          checks or items across the latest five reported dates. Unavailable
          values are not zero sales; partial totals include only matched data.
        </div>
      ) : null}
    </div>
  );
}
