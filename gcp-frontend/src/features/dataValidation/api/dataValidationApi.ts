import { ApiError, withBase } from "@/src/lib/api/client";

import type {
  OloPipelineValidationResponse,
  OloPosReconciliationResponse,
  RustyDataValidationResponse,
} from "./types";

export async function getRustyDataValidation(
  refresh = false,
): Promise<RustyDataValidationResponse> {
  const query = refresh ? "?refresh=true" : "";
  const path = `/api/admin/data-validation/rusty${query}`;
  const response = await fetch(withBase(path), {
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
  const response = await fetch(withBase(path), {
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
): Promise<OloPosReconciliationResponse> {
  const query = refresh ? "?refresh=true" : "";
  const path = `/api/admin/data-validation/olo/pos-reconciliation${query}`;
  const response = await fetch(withBase(path), {
    credentials: "include",
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    let message = `GET ${path} failed (${response.status})`;
    try {
      const payload = JSON.parse(body) as { error?: string };
      if (
        payload.error === "olo_pos_reconciliation_materialization_not_ready"
      ) {
        message =
          "Olo/POS reconciliation is not materialized yet. Run the initial Silver bootstrap.";
      }
    } catch {
      // Preserve the HTTP response when the backend did not return JSON.
    }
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
