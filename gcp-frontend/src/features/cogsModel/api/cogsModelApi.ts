import { accessFetch } from "@/src/lib/access/client";
import { withBase } from "@/src/lib/api/client";
import { fetchStores } from "@/src/lib/api/stores";

import type {
  CogsAttributionExclusionDeleteResponse,
  CogsAttributionExclusionPayload,
  CogsAttributionExclusionResponse,
  CogsAttributionExclusionsResponse,
  CogsComboParentDeleteResponse,
  CogsComboParentPayload,
  CogsComboParentResponse,
  CogsComboParentsResponse,
  CogsComboItemReceiptExamplesResponse,
  CogsCostPayload,
  CogsCostResponse,
  CogsItemSummaryResponse,
  CogsItemsResponse,
  CogsLinkMappingsResponse,
  CogsMappingNotePayload,
  CogsMappingNoteResponse,
  CogsMappingNotesResponse,
  CogsMappingReceiptExamplesResponse,
  CogsMappingPayload,
  CogsMappingResponse,
  CogsMappingsListResponse,
  CogsMappingsResetResponse,
  CogsReceiptDetailsResponse,
  CogsReviewCandidatesResponse,
  CogsStoreItemsResponse,
  CogsStoreDayResponse,
  CogsSalesSyncAdminResponse,
  CogsSalesSyncRun,
  CogsSalesSyncSettings,
  CogsUnmappedItemsResponse,
} from "./types";

export type StoreOption = {
  storeIdNum: number;
  label: string;
};

function normalizeStoreIdNum(storeKey: string): number | null {
  const raw = String(storeKey ?? "").trim();
  if (!/^\d+$/.test(raw)) return null;
  const normalized = raw.replace(/^0+/, "") || "0";
  const parsed = Number.parseInt(normalized, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function queryString(params: Record<string, string | undefined>): string {
  const pairs = Object.entries(params).filter(([, value]) => {
    if (value === undefined) return false;
    return String(value).trim().length > 0;
  });

  if (pairs.length === 0) return "";

  const q = pairs
    .map(([key, value]) => `${key}=${encodeURIComponent(String(value))}`)
    .join("&");
  return `?${q}`;
}

async function readError(
  res: Response,
  method: string,
  path: string,
): Promise<never> {
  const text = await res.text().catch(() => "");
  throw new Error(
    `${method} ${path} -> ${res.status}: ${text || res.statusText}`,
  );
}

export async function fetchAccessibleBrands(): Promise<string[]> {
  const path = "/api/auth/brands";
  const res = await accessFetch(withBase(path), {
    method: "GET",
    credentials: "include",
  });

  if (!res.ok) {
    await readError(res, "GET", path);
  }

  const data = (await res.json()) as { brands?: string[] };
  return (data.brands ?? []).filter(Boolean);
}

export async function fetchStoreOptions(
  brandKey: string,
  accessModule?: string,
): Promise<StoreOption[]> {
  const stores = await fetchStores(brandKey, { accessModule });
  return stores
    .map((store) => {
      const storeIdNum = normalizeStoreIdNum(store.store_key);
      if (storeIdNum === null) return null;
      return {
        storeIdNum,
        label: `${store.display_name} (#${storeIdNum})`,
      };
    })
    .filter((store): store is StoreOption => store !== null)
    .sort((a, b) => a.storeIdNum - b.storeIdNum);
}

export async function fetchCogsStoreDay(input: {
  brandKey: string;
  startDate: string;
  endDate: string;
  sourceSystem: string;
  storeIdNum?: number | null;
}): Promise<CogsStoreDayResponse> {
  const path = `/api/${encodeURIComponent(input.brandKey)}/cogs/store-day${queryString(
    {
      startDate: input.startDate,
      endDate: input.endDate,
      sourceSystem: input.sourceSystem,
      storeIds:
        input.storeIdNum && input.storeIdNum > 0
          ? String(input.storeIdNum)
          : undefined,
    },
  )}`;

  const res = await accessFetch(withBase(path), {
    method: "GET",
    credentials: "include",
  });
  if (!res.ok) {
    await readError(res, "GET", path);
  }
  return (await res.json()) as CogsStoreDayResponse;
}

export async function fetchCogsStoreItems(input: {
  brandKey: string;
  startDate: string;
  endDate: string;
  sourceSystem: string;
  salesSourceSystem?: string;
  storeIdNum: number;
}): Promise<CogsStoreItemsResponse> {
  const path = `/api/${encodeURIComponent(input.brandKey)}/cogs/store-items${queryString(
    {
      startDate: input.startDate,
      endDate: input.endDate,
      sourceSystem: input.sourceSystem,
      salesSourceSystem: input.salesSourceSystem?.trim() || undefined,
      storeId: String(input.storeIdNum),
    },
  )}`;

  const res = await accessFetch(withBase(path), {
    method: "GET",
    credentials: "include",
  });
  if (!res.ok) {
    await readError(res, "GET", path);
  }
  return (await res.json()) as CogsStoreItemsResponse;
}

export async function fetchCogsItemSummary(input: {
  brandKey: string;
  startDate: string;
  endDate: string;
  sourceSystem: string;
  salesSourceSystem?: string;
  cogsItemId: number;
  storeIdNum?: number | null;
}): Promise<CogsItemSummaryResponse> {
  const path = `/api/${encodeURIComponent(input.brandKey)}/cogs/item-summary${queryString(
    {
      startDate: input.startDate,
      endDate: input.endDate,
      sourceSystem: input.sourceSystem,
      salesSourceSystem: input.salesSourceSystem?.trim() || undefined,
      cogsItemId: String(input.cogsItemId),
      storeIds:
        input.storeIdNum && input.storeIdNum > 0
          ? String(input.storeIdNum)
          : undefined,
    },
  )}`;

  const res = await accessFetch(withBase(path), {
    method: "GET",
    credentials: "include",
  });
  if (!res.ok) {
    await readError(res, "GET", path);
  }
  return (await res.json()) as CogsItemSummaryResponse;
}

export async function fetchCogsUnmappedItems(input: {
  brandKey: string;
  startDate: string;
  endDate: string;
  sourceSystem: string;
  salesSourceSystem?: string;
  limit: number;
  minNetSalesCents?: number;
  storeIdNum?: number | null;
}): Promise<CogsUnmappedItemsResponse> {
  const path = `/api/${encodeURIComponent(input.brandKey)}/cogs/unmapped-items${queryString(
    {
      startDate: input.startDate,
      endDate: input.endDate,
      sourceSystem: input.sourceSystem,
      salesSourceSystem: input.salesSourceSystem?.trim() || undefined,
      limit: String(input.limit),
      minNetSalesCents:
        input.minNetSalesCents !== null &&
        input.minNetSalesCents !== undefined &&
        Number.isFinite(input.minNetSalesCents)
          ? String(Math.max(0, Math.trunc(input.minNetSalesCents)))
          : undefined,
      storeIds:
        input.storeIdNum && input.storeIdNum > 0
          ? String(input.storeIdNum)
          : undefined,
    },
  )}`;

  const res = await accessFetch(withBase(path), {
    method: "GET",
    credentials: "include",
  });
  if (!res.ok) {
    await readError(res, "GET", path);
  }
  return (await res.json()) as CogsUnmappedItemsResponse;
}

export async function fetchCogsItems(input: {
  brandKey: string;
  q?: string;
  limit?: number;
  sourceSystem?: string;
  catalogVersion?: string;
}): Promise<CogsItemsResponse> {
  const path = `/api/${encodeURIComponent(input.brandKey)}/cogs/items${queryString(
    {
      q: input.q?.trim() || undefined,
      limit:
        input.limit && input.limit > 0
          ? String(Math.trunc(input.limit))
          : undefined,
      sourceSystem: input.sourceSystem?.trim() || undefined,
      catalogVersion: input.catalogVersion?.trim() || undefined,
    },
  )}`;

  const res = await accessFetch(withBase(path), {
    method: "GET",
    credentials: "include",
  });
  if (!res.ok) {
    await readError(res, "GET", path);
  }
  return (await res.json()) as CogsItemsResponse;
}

export async function fetchCogsReviewCandidates(input: {
  brandKey: string;
  startDate: string;
  endDate: string;
  sourceSystem: string;
  salesSourceSystem?: string;
  isZeroSales?: boolean;
  limit: number;
  storeIdNum?: number | null;
}): Promise<CogsReviewCandidatesResponse> {
  const path = `/api/${encodeURIComponent(input.brandKey)}/cogs/review-candidates${queryString(
    {
      startDate: input.startDate,
      endDate: input.endDate,
      sourceSystem: input.sourceSystem,
      salesSourceSystem: input.salesSourceSystem?.trim() || undefined,
      isZeroSales:
        input.isZeroSales === undefined ? undefined : String(input.isZeroSales),
      limit: String(input.limit),
      storeIds:
        input.storeIdNum && input.storeIdNum > 0
          ? String(input.storeIdNum)
          : undefined,
    },
  )}`;

  const res = await accessFetch(withBase(path), {
    method: "GET",
    credentials: "include",
  });
  if (!res.ok) {
    await readError(res, "GET", path);
  }
  return (await res.json()) as CogsReviewCandidatesResponse;
}

export async function fetchCogsMappings(input: {
  brandKey: string;
  startDate: string;
  endDate: string;
  sourceSystem: string;
  salesSourceSystem?: string;
  limit: number;
  status?: "approved" | "unmapped" | "rejected";
  cogsItemId?: number;
  storeIdNum?: number | null;
}): Promise<CogsMappingsListResponse> {
  const path = `/api/${encodeURIComponent(input.brandKey)}/cogs/mappings${queryString(
    {
      startDate: input.startDate,
      endDate: input.endDate,
      sourceSystem: input.sourceSystem,
      salesSourceSystem: input.salesSourceSystem?.trim() || undefined,
      limit: String(input.limit),
      status: input.status,
      cogsItemId:
        input.cogsItemId && input.cogsItemId > 0
          ? String(input.cogsItemId)
          : undefined,
      storeIds:
        input.storeIdNum && input.storeIdNum > 0
          ? String(input.storeIdNum)
          : undefined,
    },
  )}`;

  const res = await accessFetch(withBase(path), {
    method: "GET",
    credentials: "include",
  });
  if (!res.ok) {
    await readError(res, "GET", path);
  }
  return (await res.json()) as CogsMappingsListResponse;
}

export async function fetchCogsMappingNotes(input: {
  brandKey: string;
  sourceSystem: string;
  limit?: number;
}): Promise<CogsMappingNotesResponse> {
  const path = `/api/${encodeURIComponent(input.brandKey)}/cogs/mapping-notes${queryString(
    {
      sourceSystem: input.sourceSystem,
      limit:
        input.limit && input.limit > 0
          ? String(Math.trunc(input.limit))
          : undefined,
    },
  )}`;

  const res = await accessFetch(withBase(path), {
    method: "GET",
    credentials: "include",
  });
  if (!res.ok) {
    await readError(res, "GET", path);
  }
  return (await res.json()) as CogsMappingNotesResponse;
}

export async function fetchCogsAttributionExclusions(input: {
  brandKey: string;
  sourceSystem: string;
  limit?: number;
}): Promise<CogsAttributionExclusionsResponse> {
  const path = `/api/${encodeURIComponent(input.brandKey)}/cogs/attribution-exclusions${queryString(
    {
      sourceSystem: input.sourceSystem,
      limit:
        input.limit && input.limit > 0
          ? String(Math.trunc(input.limit))
          : undefined,
    },
  )}`;

  const res = await accessFetch(withBase(path), {
    method: "GET",
    credentials: "include",
  });
  if (!res.ok) {
    await readError(res, "GET", path);
  }
  return (await res.json()) as CogsAttributionExclusionsResponse;
}

export async function fetchCogsComboParents(input: {
  brandKey: string;
  sourceSystem: string;
  limit?: number;
}): Promise<CogsComboParentsResponse> {
  const path = `/api/${encodeURIComponent(input.brandKey)}/cogs/combo-parents${queryString(
    {
      sourceSystem: input.sourceSystem,
      limit:
        input.limit && input.limit > 0
          ? String(Math.trunc(input.limit))
          : undefined,
    },
  )}`;

  const res = await accessFetch(withBase(path), {
    method: "GET",
    credentials: "include",
  });
  if (!res.ok) {
    await readError(res, "GET", path);
  }
  return (await res.json()) as CogsComboParentsResponse;
}

export async function fetchCogsMappingReceiptExamples(input: {
  brandKey: string;
  startDate: string;
  endDate: string;
  sourceSystem: string;
  buttonName: string;
  itemId?: string;
  limit?: number;
  offset?: number;
  storeIdNum?: number | null;
}): Promise<CogsMappingReceiptExamplesResponse> {
  const path = `/api/${encodeURIComponent(input.brandKey)}/cogs/mapping-receipts${queryString(
    {
      startDate: input.startDate,
      endDate: input.endDate,
      sourceSystem: input.sourceSystem,
      buttonName: input.buttonName,
      itemId: input.itemId?.trim() || undefined,
      limit:
        input.limit && input.limit > 0
          ? String(Math.trunc(input.limit))
          : undefined,
      offset:
        input.offset && input.offset > 0
          ? String(Math.trunc(input.offset))
          : undefined,
      storeIds:
        input.storeIdNum && input.storeIdNum > 0
          ? String(input.storeIdNum)
          : undefined,
    },
  )}`;

  const res = await accessFetch(withBase(path), {
    method: "GET",
    credentials: "include",
  });
  if (!res.ok) {
    await readError(res, "GET", path);
  }
  return (await res.json()) as CogsMappingReceiptExamplesResponse;
}

export async function fetchCogsComboItemReceiptExamples(input: {
  brandKey: string;
  startDate: string;
  endDate: string;
  sourceSystem: string;
  cogsItemId: number;
  limit?: number;
  offset?: number;
  storeIdNum?: number | null;
}): Promise<CogsComboItemReceiptExamplesResponse> {
  const path = `/api/${encodeURIComponent(input.brandKey)}/cogs/combo-item-receipts${queryString(
    {
      startDate: input.startDate,
      endDate: input.endDate,
      sourceSystem: input.sourceSystem,
      cogsItemId: String(input.cogsItemId),
      limit:
        input.limit && input.limit > 0
          ? String(Math.trunc(input.limit))
          : undefined,
      offset:
        input.offset && input.offset > 0
          ? String(Math.trunc(input.offset))
          : undefined,
      storeIds:
        input.storeIdNum && input.storeIdNum > 0
          ? String(input.storeIdNum)
          : undefined,
    },
  )}`;

  const res = await accessFetch(withBase(path), {
    method: "GET",
    credentials: "include",
  });
  if (!res.ok) {
    await readError(res, "GET", path);
  }
  return (await res.json()) as CogsComboItemReceiptExamplesResponse;
}

export async function fetchCogsReceiptDetails(input: {
  brandKey: string;
  businessDate: string;
  storeIdNum: number;
  receiptKey: string;
  sourceSystem: string;
}): Promise<CogsReceiptDetailsResponse> {
  const path = `/api/${encodeURIComponent(input.brandKey)}/cogs/receipt-details${queryString(
    {
      businessDate: input.businessDate,
      storeId: String(input.storeIdNum),
      receiptKey: input.receiptKey,
      sourceSystem: input.sourceSystem,
    },
  )}`;

  const res = await accessFetch(withBase(path), {
    method: "GET",
    credentials: "include",
  });
  if (!res.ok) {
    await readError(res, "GET", path);
  }
  return (await res.json()) as CogsReceiptDetailsResponse;
}

export async function createCogsMapping(input: {
  brandKey: string;
  payload: CogsMappingPayload;
}): Promise<CogsMappingResponse> {
  const path = `/api/${encodeURIComponent(input.brandKey)}/cogs/mappings`;
  const res = await accessFetch(withBase(path), {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(input.payload),
  });

  if (!res.ok) {
    await readError(res, "POST", path);
  }

  return (await res.json()) as CogsMappingResponse;
}

export async function linkCogsMappingsFromItem(input: {
  brandKey: string;
  payload: {
    sourceSystemFrom?: string;
    sourceSystemTo?: string;
    sourceCogsItemId: number;
    targetCogsItemId: number;
  };
}): Promise<CogsLinkMappingsResponse> {
  const path = `/api/${encodeURIComponent(input.brandKey)}/cogs/mappings/link-items`;
  const res = await accessFetch(withBase(path), {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(input.payload),
  });

  if (!res.ok) {
    await readError(res, "POST", path);
  }

  return (await res.json()) as CogsLinkMappingsResponse;
}

export async function saveCogsMappingNote(input: {
  brandKey: string;
  payload: CogsMappingNotePayload;
}): Promise<CogsMappingNoteResponse> {
  const path = `/api/${encodeURIComponent(input.brandKey)}/cogs/mapping-notes`;
  const res = await accessFetch(withBase(path), {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(input.payload),
  });
  if (!res.ok) {
    await readError(res, "POST", path);
  }
  return (await res.json()) as CogsMappingNoteResponse;
}

export async function createCogsAttributionExclusion(input: {
  brandKey: string;
  payload: CogsAttributionExclusionPayload;
}): Promise<CogsAttributionExclusionResponse> {
  const path = `/api/${encodeURIComponent(input.brandKey)}/cogs/attribution-exclusions`;
  const res = await accessFetch(withBase(path), {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(input.payload),
  });
  if (!res.ok) {
    await readError(res, "POST", path);
  }
  return (await res.json()) as CogsAttributionExclusionResponse;
}

export async function deleteCogsAttributionExclusion(input: {
  brandKey: string;
  payload: Pick<
    CogsAttributionExclusionPayload,
    "sourceSystem" | "itemId" | "buttonName"
  >;
}): Promise<CogsAttributionExclusionDeleteResponse> {
  const path = `/api/${encodeURIComponent(input.brandKey)}/cogs/attribution-exclusions`;
  const res = await accessFetch(withBase(path), {
    method: "DELETE",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(input.payload),
  });
  if (!res.ok) {
    await readError(res, "DELETE", path);
  }
  return (await res.json()) as CogsAttributionExclusionDeleteResponse;
}

export async function createCogsComboParent(input: {
  brandKey: string;
  payload: CogsComboParentPayload;
}): Promise<CogsComboParentResponse> {
  const path = `/api/${encodeURIComponent(input.brandKey)}/cogs/combo-parents`;
  const res = await accessFetch(withBase(path), {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(input.payload),
  });
  if (!res.ok) {
    await readError(res, "POST", path);
  }
  return (await res.json()) as CogsComboParentResponse;
}

export async function deleteCogsComboParent(input: {
  brandKey: string;
  payload: Pick<
    CogsComboParentPayload,
    "sourceSystem" | "itemId" | "buttonName"
  >;
}): Promise<CogsComboParentDeleteResponse> {
  const path = `/api/${encodeURIComponent(input.brandKey)}/cogs/combo-parents`;
  const res = await accessFetch(withBase(path), {
    method: "DELETE",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(input.payload),
  });
  if (!res.ok) {
    await readError(res, "DELETE", path);
  }
  return (await res.json()) as CogsComboParentDeleteResponse;
}

export async function resetCogsMappings(input: {
  brandKey: string;
  sourceSystem?: string;
}): Promise<CogsMappingsResetResponse> {
  const path = `/api/${encodeURIComponent(input.brandKey)}/cogs/mappings/reset`;
  const res = await accessFetch(withBase(path), {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      sourceSystem: input.sourceSystem,
    }),
  });

  if (!res.ok) {
    await readError(res, "POST", path);
  }

  return (await res.json()) as CogsMappingsResetResponse;
}

export async function createCogsCost(input: {
  brandKey: string;
  payload: CogsCostPayload;
}): Promise<CogsCostResponse> {
  const path = `/api/${encodeURIComponent(input.brandKey)}/cogs/costs`;
  const res = await accessFetch(withBase(path), {
    method: "POST",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(input.payload),
  });

  if (!res.ok) {
    await readError(res, "POST", path);
  }

  return (await res.json()) as CogsCostResponse;
}

export async function fetchCogsSalesSyncAdmin(
  brandKey: string,
): Promise<CogsSalesSyncAdminResponse> {
  const path = `/api/${encodeURIComponent(brandKey)}/cogs/sync-admin`;
  const res = await accessFetch(withBase(path), {
    method: "GET",
    credentials: "include",
  });
  if (!res.ok) {
    await readError(res, "GET", path);
  }
  return (await res.json()) as CogsSalesSyncAdminResponse;
}

export async function saveCogsSalesSyncAdmin(input: {
  brandKey: string;
  settings: Pick<
    CogsSalesSyncSettings,
    | "scheduleEnabled"
    | "scheduleTimeLocal"
    | "scheduleTimezone"
    | "lookbackDays"
    | "alertRecipients"
  >;
}): Promise<{ settings: CogsSalesSyncSettings }> {
  const path = `/api/${encodeURIComponent(input.brandKey)}/cogs/sync-admin`;
  const res = await accessFetch(withBase(path), {
    method: "PUT",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input.settings),
  });
  if (!res.ok) {
    await readError(res, "PUT", path);
  }
  return (await res.json()) as { settings: CogsSalesSyncSettings };
}

export async function startCogsSalesSync(input: {
  brandKey: string;
  startDate: string;
  endDate: string;
  triggerType?: "manual" | "backfill";
}): Promise<{ run: CogsSalesSyncRun }> {
  const path = `/api/${encodeURIComponent(input.brandKey)}/cogs/sync-admin/runs`;
  const res = await accessFetch(withBase(path), {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      startDate: input.startDate,
      endDate: input.endDate,
      triggerType: input.triggerType ?? "manual",
    }),
  });
  if (!res.ok) {
    await readError(res, "POST", path);
  }
  return (await res.json()) as { run: CogsSalesSyncRun };
}
