import { accessFetch } from "@/src/lib/access/client";
import { ApiError, withBase } from "@/src/lib/api/client";

import type {
  HistoricalCheckDetailResponse,
  HistoricalCheckSummaryResponse,
  HistoricalChecksFilters,
  HistoricalChecksListResponse,
  HistoricalCheckStoresResponse,
} from "./types";

export const HISTORICAL_CHECKS_PATH = "/api/dunn/historical-checks";
export const HISTORICAL_CHECK_STORES_PATH = `${HISTORICAL_CHECKS_PATH}/stores`;
export const HISTORICAL_CHECK_SUMMARY_PATH = `${HISTORICAL_CHECKS_PATH}/summary`;
export const HISTORICAL_CHECKS_PAGE_SIZE = 50;

async function requestJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await accessFetch(withBase(path), {
    credentials: "include",
    signal,
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new ApiError(
      `GET ${path} failed (${response.status}): ${text || response.statusText}`,
      response.status,
      text,
    );
  }
  return (await response.json()) as T;
}

export function buildHistoricalChecksListPath(input: {
  filters: HistoricalChecksFilters;
  cursor?: string | null;
  limit?: number;
}): string {
  const params = buildHistoricalCheckFilterParams(input.filters);
  params.set("limit", String(input.limit ?? HISTORICAL_CHECKS_PAGE_SIZE));
  const cursor = String(input.cursor ?? "").trim();
  if (cursor) params.set("cursor", cursor);
  return `${HISTORICAL_CHECKS_PATH}?${params.toString()}`;
}

export function buildHistoricalChecksSummaryPath(
  filters: HistoricalChecksFilters,
): string {
  const params = buildHistoricalCheckFilterParams(filters);
  return `${HISTORICAL_CHECK_SUMMARY_PATH}?${params.toString()}`;
}

function buildHistoricalCheckFilterParams(
  filters: HistoricalChecksFilters,
): URLSearchParams {
  const params = new URLSearchParams({
    startDate: filters.startDate,
    endDate: filters.endDate,
  });
  const optionalValues = {
    storeId: filters.storeId,
    checkId: filters.checkId,
  };
  for (const [key, value] of Object.entries(optionalValues)) {
    const normalized = String(value ?? "").trim();
    if (normalized) params.set(key, normalized);
  }
  return params;
}

export function buildHistoricalCheckDetailPath(input: {
  historicalCheckId: string;
}): string {
  return `${HISTORICAL_CHECKS_PATH}/${encodeURIComponent(
    String(input.historicalCheckId).trim(),
  )}`;
}

export function listHistoricalChecks(
  input: {
    filters: HistoricalChecksFilters;
    cursor?: string | null;
    limit?: number;
  },
  signal?: AbortSignal,
): Promise<HistoricalChecksListResponse> {
  return requestJson<HistoricalChecksListResponse>(
    buildHistoricalChecksListPath(input),
    signal,
  );
}

export function getHistoricalCheck(
  input: { historicalCheckId: string },
  signal?: AbortSignal,
): Promise<HistoricalCheckDetailResponse> {
  return requestJson<HistoricalCheckDetailResponse>(
    buildHistoricalCheckDetailPath(input),
    signal,
  );
}

export function listHistoricalCheckStores(
  signal?: AbortSignal,
): Promise<HistoricalCheckStoresResponse> {
  return requestJson<HistoricalCheckStoresResponse>(
    HISTORICAL_CHECK_STORES_PATH,
    signal,
  );
}

export function summarizeHistoricalChecks(
  filters: HistoricalChecksFilters,
  signal?: AbortSignal,
): Promise<HistoricalCheckSummaryResponse> {
  return requestJson<HistoricalCheckSummaryResponse>(
    buildHistoricalChecksSummaryPath(filters),
    signal,
  );
}

export function buildHistoricalChecksDefaultFilters(
  availability?: HistoricalCheckStoresResponse["availability"],
  today = new Date(),
): HistoricalChecksFilters {
  const fallbackEndDate = [
    today.getFullYear(),
    String(today.getMonth() + 1).padStart(2, "0"),
    String(today.getDate()).padStart(2, "0"),
  ].join("-");
  const endDate =
    availability?.endDate && isCalendarDate(availability.endDate)
      ? availability.endDate
      : fallbackEndDate;
  const start = new Date(`${endDate}T00:00:00.000Z`);
  start.setUTCDate(start.getUTCDate() - 6);
  const recentStartDate = start.toISOString().slice(0, 10);
  const availabilityStartDate =
    availability?.startDate && isCalendarDate(availability.startDate)
      ? availability.startDate
      : null;

  return {
    startDate:
      availabilityStartDate && recentStartDate < availabilityStartDate
        ? availabilityStartDate
        : recentStartDate,
    endDate,
    storeId: "",
    checkId: "",
  };
}

export function validateHistoricalChecksFilters(
  filters: HistoricalChecksFilters,
): string | null {
  if (!isCalendarDate(filters.startDate)) {
    return "Choose a valid start date.";
  }
  if (!isCalendarDate(filters.endDate)) {
    return "Choose a valid end date.";
  }
  if (filters.startDate > filters.endDate) {
    return "Start date cannot be after end date.";
  }
  const start = Date.parse(`${filters.startDate}T00:00:00.000Z`);
  const end = Date.parse(`${filters.endDate}T00:00:00.000Z`);
  const inclusiveDays = Math.floor((end - start) / 86_400_000) + 1;
  if (inclusiveDays > 366) {
    return "Date range cannot exceed 366 days.";
  }
  return null;
}

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}
