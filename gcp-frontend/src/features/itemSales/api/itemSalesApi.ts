import { accessFetch } from "@/src/lib/access/client";
import { withBase } from "@/src/lib/api/client";
import { ITEM_SALES_BRANDS, type ItemSalesBrand } from "../brands";

export type ItemSalesSource = "plum" | "xformity";

export type ItemSelection = {
  itemId: string;
  itemName: string;
  buttonNames: string[];
};

export type CatalogItem = ItemSelection & {
  firstSeen: string | null;
  lastSeen: string | null;
  storeCount?: number;
  mappingStatus?: "mapped" | "candidate" | "unmapped";
  mappingEvidence?: string;
};

export type ItemGroup = {
  id: number;
  name: string;
  version: number;
  items: ItemSelection[];
  defaultStoreIds: number[];
  createdAt: string;
  updatedAt: string;
  createdByEmail?: string;
  updatedByEmail?: string;
  archivedAt: string | null;
};

export type ItemSalesStore = { id: number; name: string };
export type ItemSalesBootstrap = {
  canManageGroups?: boolean;
  canSearchCatalog?: boolean;
  canExport?: boolean;
  groups: ItemGroup[];
  stores: ItemSalesStore[];
  availableThrough: string | null;
  availableFrom?: string | null;
  updatedAt?: string | null;
};

export type GroupSaveInput = {
  name: string;
  items: ItemSelection[];
  defaultStoreIds: number[];
  version?: number;
};

export type GroupAuditEntry = {
  id: number;
  groupId: number;
  groupName?: string;
  version: number;
  action: string;
  actorEmail: string;
  createdAt: string;
  changes: string[];
  before: ItemGroup | null;
  after: ItemGroup;
};

export type GroupAuditResponse = {
  entries: GroupAuditEntry[];
  nextCursor: number | null;
};

export type ItemSalesExportInput = {
  source?: ItemSalesSource;
  startDate: string;
  endDate: string;
  storeIds: number[];
  items: ItemSelection[];
  groupId?: number;
  groupVersion?: number;
};

export class ItemSalesApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
  ) {
    super(message);
    this.name = "ItemSalesApiError";
  }
}

export function isStaleItemGroupError(error: unknown): boolean {
  // Both a duplicate name and a stale version return 409. Only the latter
  // requires reloading the group; other failures retain the user's modal.
  return (
    error instanceof ItemSalesApiError &&
    error.status === 409 &&
    error.code === "conflict"
  );
}

export function csvDownloadName(
  value: string | null,
  fallback: string,
): string {
  const match =
    value?.match(/filename\*=UTF-8''([^;]+)/i) ??
    value?.match(/filename="?([^";]+)"?/i);
  if (!match?.[1]) return fallback;
  try {
    return decodeURIComponent(match[1]).replace(/[\\/\r\n]/g, "_");
  } catch {
    return fallback;
  }
}

export function createItemSalesApi(brand: ItemSalesBrand) {
  const config = ITEM_SALES_BRANDS[brand];
  const groupQuery =
    brand === "dunn_brothers" ? "?groupCodeSystem=xformity" : "";
  let pending = new AbortController();
  // Each client is fixed to one brand. Cancel old requests on unmount; renewing
  // the controller also supports React's development effect setup/cleanup cycle.
  function cancelPendingRequests() {
    pending.abort();
    pending = new AbortController();
  }

  async function request(
    path: string,
    init: RequestInit = {},
  ): Promise<Response> {
    const signal = init.signal
      ? AbortSignal.any([pending.signal, init.signal])
      : pending.signal;
    signal.throwIfAborted();
    const response = await accessFetch(withBase(`${config.apiRoot}${path}`), {
      credentials: "include",
      ...init,
      signal,
      headers: { "Content-Type": "application/json", ...init.headers },
    });
    signal.throwIfAborted();
    if (!response.ok) {
      let message = `Unable to complete this request (${response.status}).`;
      let code: string | undefined;
      try {
        const body = (await response.json()) as {
          detail?: string;
          message?: string;
          error?: string;
        };
        message = body.detail || body.message || message;
        code = typeof body.error === "string" ? body.error : undefined;
      } catch {
        // A proxy may return a non-JSON error; keep the actionable fallback.
      }
      throw new ItemSalesApiError(message, response.status, code);
    }
    return response;
  }

  async function json<T>(path: string, init?: RequestInit): Promise<T> {
    const signal = pending.signal;
    const result = (await (await request(path, init)).json()) as T;
    signal.throwIfAborted();
    return result;
  }

  function sourceQuery(source?: ItemSalesSource) {
    return (
      groupQuery +
      (brand === "dunn_brothers" && source === "xformity"
        ? "&source=xformity"
        : "")
    );
  }

  function fetchItemSalesBootstrap(
    source?: ItemSalesSource,
  ): Promise<ItemSalesBootstrap> {
    return json(`/bootstrap${sourceQuery(source)}`);
  }

  async function saveItemGroup(
    input: GroupSaveInput,
    groupId?: number,
    source?: ItemSalesSource,
  ): Promise<ItemGroup> {
    const response = await json<{ group: ItemGroup }>(
      groupId == null
        ? `/groups${sourceQuery(source)}`
        : `/groups/${groupId}${sourceQuery(source)}`,
      { method: groupId == null ? "POST" : "PUT", body: JSON.stringify(input) },
    );
    return response.group;
  }

  async function archiveItemGroup(
    groupId: number,
    version: number,
  ): Promise<void> {
    await request(`/groups/${groupId}${groupQuery}`, {
      method: "DELETE",
      body: JSON.stringify({ version }),
    });
  }

  type CatalogResponse = {
    items: CatalogItem[];
    availableThrough: string | null;
    truncated: boolean;
  };

  async function searchItemSalesCatalog(
    input: {
      storeIds: number[];
      search?: string;
      ids?: string[];
      codeSystem?: "xformity";
      source?: ItemSalesSource;
    },
    signal?: AbortSignal,
  ): Promise<CatalogResponse> {
    const lookup = (ids?: string[]) =>
      json<CatalogResponse>("/catalog", {
        method: "POST",
        body: JSON.stringify({ ...input, ids }),
        signal,
      });
    // A mapped code has one record. Keep 250-code selections within the
    // catalogue's 200-result page size when pasting or loading a group.
    if (
      input.codeSystem === "xformity" &&
      input.ids &&
      input.ids.length > 200 &&
      input.ids.length <= 250
    ) {
      const [first, last] = await Promise.all([
        lookup(input.ids.slice(0, 125)),
        lookup(input.ids.slice(125)),
      ]);
      return {
        items: [...first.items, ...last.items],
        availableThrough: first.availableThrough,
        truncated: first.truncated || last.truncated,
      };
    }
    return lookup(input.ids);
  }

  function fetchItemGroupAudit(
    groupId?: number,
    cursor?: number,
  ): Promise<GroupAuditResponse> {
    const query = new URLSearchParams();
    if (groupId != null) query.set("groupId", String(groupId));
    if (cursor) query.set("beforeId", String(cursor));
    query.set("limit", "25");
    if (brand === "dunn_brothers") query.set("groupCodeSystem", "xformity");
    return json(`/audit?${query}`);
  }

  async function downloadItemSalesCsv(
    input:
      | ItemSalesExportInput
      | (Omit<ItemSalesExportInput, "items" | "groupId" | "groupVersion"> & {
          groupId: number;
          groupVersion: number;
        }),
  ): Promise<{
    filename: string;
    rowCount: number | null;
    availableThrough: string | null;
    warnings: string[];
  }> {
    const signal = pending.signal;
    const response = await request(`/export${groupQuery}`, {
      method: "POST",
      body: JSON.stringify(input),
    });
    const filename = csvDownloadName(
      response.headers.get("content-disposition"),
      `${config.filenamePrefix}_Item_Sales_${input.startDate}_to_${input.endDate}.csv`,
    );
    const blob = await response.blob();
    signal.throwIfAborted();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    const rowCount = response.headers.get("x-export-row-count");
    let warnings: string[] = [];
    try {
      const parsed: unknown = JSON.parse(
        decodeURIComponent(response.headers.get("x-export-warnings") ?? "[]"),
      );
      if (Array.isArray(parsed))
        warnings = parsed.filter(
          (value): value is string => typeof value === "string",
        );
    } catch {
      // The CSV retains all row-level statuses even if a proxy strips metadata.
    }
    return {
      filename,
      rowCount:
        rowCount != null && /^\d+$/.test(rowCount) ? Number(rowCount) : null,
      availableThrough: response.headers.get("x-data-available-through"),
      warnings,
    };
  }

  return {
    fetchItemSalesBootstrap,
    saveItemGroup,
    archiveItemGroup,
    searchItemSalesCatalog,
    fetchItemGroupAudit,
    downloadItemSalesCsv,
    cancelPendingRequests,
  };
}

// Retain the original Dunn helpers for existing callers.
export const {
  fetchItemSalesBootstrap,
  saveItemGroup,
  archiveItemGroup,
  searchItemSalesCatalog,
  fetchItemGroupAudit,
  downloadItemSalesCsv,
} = createItemSalesApi("dunn_brothers");
