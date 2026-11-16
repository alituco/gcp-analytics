import { accessFetch } from "@/src/lib/access/client";
import { ApiError, withBase } from "@/src/lib/api/client";

import type {
  DunnDataValidationResponse,
  DunnItemReconciliationResponse,
  MetricCoverageResponse,
  OloPipelineValidationResponse,
  OloPosReconciliationResponse,
  RustyDataValidationResponse,
} from "./types";

export async function getMetricCoverage(input: {
  brandKey: "rusty_taco" | "dunn_brothers";
  asOf?: string;
  windowDays: number;
}): Promise<MetricCoverageResponse> {
  const query = new URLSearchParams({
    brandKey: input.brandKey,
    windowDays: String(input.windowDays),
  });
  if (input.asOf) query.set("asOf", input.asOf);
  const path = `/api/admin/data-validation/metric-coverage?${query.toString()}`;
  const response = await accessFetch(withBase(path), {
    credentials: "include",
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    const message = `GET ${path} failed (${response.status})`;
    throw new ApiError(
      body || response.statusText
        ? `${message}: ${body || response.statusText}`
        : message,
      response.status,
      body,
    );
  }
  return (await response.json()) as MetricCoverageResponse;
}

export async function getDunnDataValidation(
  refresh = false,
): Promise<DunnDataValidationResponse> {
  const query = refresh ? "?refresh=true" : "";
  const path = `/api/admin/data-validation/dunn${query}`;
  const response = await accessFetch(withBase(path), {
    credentials: "include",
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    const message = `GET ${path} failed (${response.status})`;
    throw new ApiError(
      body || response.statusText
        ? `${message}: ${body || response.statusText}`
        : message,
      response.status,
      body,
    );
  }
  return (await response.json()) as DunnDataValidationResponse;
}

export async function getDunnItemReconciliation(
  refresh = false,
): Promise<DunnItemReconciliationResponse> {
  const query = refresh ? "?refresh=true" : "";
  const path = `/api/admin/data-validation/dunn/items${query}`;
  const response = await accessFetch(withBase(path), {
    credentials: "include",
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    const message = `GET ${path} failed (${response.status})`;
    throw new ApiError(
      body || response.statusText
        ? `${message}: ${body || response.statusText}`
        : message,
      response.status,
      body,
    );
  }
  return (await response.json()) as DunnItemReconciliationResponse;
}

export async function getRustyDataValidation(
  refresh = false,
): Promise<RustyDataValidationResponse> {
  const query = refresh ? "?refresh=true" : "";
  const path = `/api/admin/data-validation/rusty${query}`;
  const response = await accessFetch(withBase(path), {
    credentials: "include",
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    let message = `GET ${path} failed (${response.status})`;
    let materializationNotReady = false;
    try {
      const payload = JSON.parse(body) as { error?: string };
      if (payload.error === "data_validation_materialization_not_ready") {
        materializationNotReady = true;
        message =
          "Materialized validation data is not ready. Run the initial Silver bootstrap.";
      }
    } catch {
      // Keep the HTTP error when the backend did not return JSON.
    }
    throw new ApiError(
      !materializationNotReady && (body || response.statusText)
        ? `${message}: ${body || response.statusText}`
        : message,
      response.status,
      body,
    );
  }
  return (await response.json()) as RustyDataValidationResponse;
}

export async function getOloPipelineValidation(
  refresh = false,
): Promise<OloPipelineValidationResponse> {
  const query = refresh ? "?refresh=true" : "";
  const path = `/api/admin/data-validation/olo${query}`;
  const response = await accessFetch(withBase(path), {
    credentials: "include",
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    const message = `GET ${path} failed (${response.status})`;
    throw new ApiError(
      body || response.statusText
        ? `${message}: ${body || response.statusText}`
        : message,
      response.status,
      body,
    );
  }
  return (await response.json()) as OloPipelineValidationResponse;
}

export async function getOloPosReconciliation(
  refresh = false,
  days = 7,
): Promise<OloPosReconciliationResponse> {
  const maxAttempts = 100;
  let requestRefresh = refresh;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const query = new URLSearchParams({ days: String(days) });
    if (requestRefresh) query.set("refresh", "true");
    const path = `/api/admin/data-validation/olo/pos-reconciliation?${query.toString()}`;
    const response = await accessFetch(withBase(path), {
      credentials: "include",
    });

    if (response.status === 202) {
      requestRefresh = false;
      const retryAfterSeconds = Number(response.headers.get("retry-after"));
      const waitMs =
        Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
          ? retryAfterSeconds * 1000
          : 3000;
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      continue;
    }

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      const message = `GET ${path} failed (${response.status})`;
      throw new ApiError(
        body || response.statusText
          ? `${message}: ${body || response.statusText}`
          : message,
        response.status,
        body,
      );
    }

    return (await response.json()) as OloPosReconciliationResponse;
  }

  throw new ApiError(
    "Olo/POS reconciliation did not finish within five minutes.",
    504,
  );
}
