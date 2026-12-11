import { loadSelectionRegistry } from "../services/dunn/itemSales/publishedXformityRules";
import { randomUUID } from "node:crypto";
import { AthenaQueryTimeoutError } from "../services/athena/athena.service";
import { auditUser } from "../services/auth/impersonation";
import { createAccessDeliveryGuard } from "../services/accessV2/delivery";
import type { Request, Response } from "express";
import { authorizeModuleOperation } from "../services/accessV2/policy";
import { isAccessReportingContext } from "../services/accessV2/readBoundary";
import { ItemCatalogUnavailableError } from "../services/itemCatalog/errors";
import {
  archiveDunnItemSalesGroup,
  createDunnItemSalesGroup,
  DunnItemSalesRepositoryError,
  getDunnItemSalesGroup,
  listDunnItemSalesAudit,
  listDunnItemSalesGroups,
  listDunnItemSalesStores,
  normalizeDunnItemSelections,
  updateDunnItemSalesGroup,
  type DunnItemSalesGroup,
} from "../repositories/dunnItemSales.repo";
import {
  requireRequestAuthContext,
  resolveScopedStoreIdNums,
  type RequestAuthContext,
} from "../services/auth/authorization.service";
import {
  buildDunnItemSalesCsv,
  getDunnItemSalesAvailability,
  ItemSalesInputError,
  searchDunnItemSalesCatalog,
} from "../services/dunn/itemSales/itemSales.service";

import { searchXformityCatalog } from "../services/dunn/itemSales/xformityCatalog";

import {
  buildBiItemSalesCsv,
  getBiItemSalesAvailability,
  searchBiItemSalesCatalog,
  validateBiItems,
} from "../services/dunn/itemSales/biItemSales";
import { getXformityRule } from "../services/dunn/itemSales/xformityRegistry";

const BRAND = "dunn_brothers";

async function requireAccess(
  req: Request,
  res: Response,
): Promise<RequestAuthContext | null> {
  const authz = await requireRequestAuthContext(req, res);
  if (!authz) return null;
  if (
    authz.accessProfile === "dbac_reporting" ||
    !authz.hasBrandAccess(BRAND) ||
    !authz.hasCapability("analytics.read")
  ) {
    res.status(403).json({
      error: "forbidden",
      detail: "Dunn restaurant analytics access is required.",
    });
    return null;
  }
  res.setHeader("Cache-Control", "no-store");
  return authz;
}

function fail(res: Response, error: unknown): void {
  if (error instanceof DunnItemSalesRepositoryError) {
    res
      .status(
        error.code === "conflict" || error.code === "name_conflict"
          ? 409
          : error.code === "not_found"
            ? 404
            : 400,
      )
      .json({ error: error.code, detail: error.message });
    return;
  }
  if (error instanceof ItemSalesInputError) {
    res.status(400).json({ error: "bad_request", detail: error.message });
    return;
  }
  if (error instanceof ItemCatalogUnavailableError) {
    res.status(503).json({ error: error.code, detail: error.message });
    return;
  }
  console.error("[dunn/item-sales] request failed", error);
  res.status(500).json({
    error: "internal_error",
    detail: "Unable to complete the Item Sales request. Please try again.",
  });
}

function positiveInteger(value: unknown, label: string): number {
  if (
    (typeof value !== "number" && typeof value !== "string") ||
    !/^\d+$/.test(String(value)) ||
    !Number.isSafeInteger(Number(value)) ||
    Number(value) <= 0
  )
    throw new DunnItemSalesRepositoryError(
      "bad_request",
      `${label} must be a positive integer.`,
    );
  return Number(value);
}

function storeSelection(
  value: unknown,
  required: boolean,
): number[] | undefined {
  if (value === undefined && !required) return undefined;
  if (!Array.isArray(value) || value.length === 0 || value.length > 500) {
    throw new DunnItemSalesRepositoryError(
      "bad_request",
      "Select between 1 and 500 stores.",
    );
  }
  return [...new Set(value.map((id) => positiveInteger(id, "Store number")))];
}

function defaultStoreSelection(value: unknown): number[] {
  if (Array.isArray(value) && value.length === 0) return [];
  return storeSelection(value, true)!;
}

function scopeStores(
  authz: RequestAuthContext,
  res: Response,
  ids?: number[],
): number[] | null {
  const scope = resolveScopedStoreIdNums(authz, BRAND, ids);
  if (!scope.ok) {
    res.status(scope.status).json({ error: scope.error, detail: scope.detail });
    return null;
  }
  return scope.storeIds;
}

function canPerformItemSalesAction(
  authz: RequestAuthContext,
  action: "export" | "catalog.search" | "groups.create",
): boolean {
  if (!authz.accessV2) return true;
  const context = authz.accessV2.context;
  return Boolean(
    context &&
    authorizeModuleOperation(context, {
      moduleId: "item-sales",
      brandKey: BRAND,
      action,
    }).ok,
  );
}

function itemSalesSource(req: Request): "plum" | "xformity" {
  const source = req.query.source ?? req.body?.source ?? "plum";
  if (source !== "plum" && source !== "xformity")
    throw new DunnItemSalesRepositoryError(
      "bad_request",
      "Choose Plum or BI Tool.",
    );
  return source;
}

// A shared group stores xFormity codes. Its optional button label describes
// the Plum mapping, even when the group was edited using native BI products.
async function sharedGroupInput(req: Request) {
  if (itemSalesSource(req) === "plum") return req.body;
  const items = validateBiItems(req.body?.items);
  const registry = await loadSelectionRegistry(items);
  return {
    ...req.body,
    items: items.map((item) => {
      const rule = getXformityRule(item.itemId, registry);
      return {
        itemId: item.itemId,
        itemName: rule?.name ?? item.itemName,
        buttonNames: rule && rule.mode !== "withheld" ? [rule.name] : [],
      };
    }),
  };
}

function wantsXformityGroups(req: Request): boolean {
  return req.query.groupCodeSystem === "xformity";
}

function requireMappedItems(req: Request, items: unknown): void {
  if (
    wantsXformityGroups(req) &&
    (!Array.isArray(items) ||
      !items.length ||
      !items.every(
        (item) =>
          typeof item?.itemId === "string" && /^xf:[0-9]+$/.test(item.itemId),
      ))
  ) {
    throw new DunnItemSalesRepositoryError(
      "bad_request",
      "Choose products using their xFormity codes.",
    );
  }
}

function readableGroups(
  groups: DunnItemSalesGroup[],
  storeIds: readonly number[],
) {
  if (!isAccessReportingContext()) return groups;
  const allowed = new Set(storeIds);
  return groups.map((group) => ({
    id: group.id,
    name: group.name,
    version: group.version,
    items: group.items,
    createdAt: group.createdAt,
    updatedAt: group.updatedAt,
    archivedAt: group.archivedAt,
    defaultStoreIds: group.defaultStoreIds.filter((id) => allowed.has(id)),
  }));
}

export async function getDunnItemSalesBootstrap(
  req: Request,
  res: Response,
): Promise<void> {
  const authz = await requireAccess(req, res);
  if (!authz) return;
  const storeIds = scopeStores(authz, res);
  if (!storeIds) return;
  try {
    const [groups, stores] = await Promise.all([
      req.query.includeGroups === "false"
        ? []
        : listDunnItemSalesGroups(wantsXformityGroups(req)),
      listDunnItemSalesStores(storeIds),
    ]);
    const lookup =
      itemSalesSource(req) === "xformity"
        ? getBiItemSalesAvailability
        : getDunnItemSalesAvailability;
    const availability = await lookup(stores.map((store) => store.id));
    res.json({
      groups: readableGroups(groups, storeIds),
      canSearchCatalog: canPerformItemSalesAction(authz, "catalog.search"),
      canManageGroups: canPerformItemSalesAction(authz, "groups.create"),
      canExport: canPerformItemSalesAction(authz, "export"),
      stores,
      ...availability,
    });
  } catch (error) {
    fail(res, error);
  }
}

export async function getDunnItemSalesGroups(
  req: Request,
  res: Response,
): Promise<void> {
  const authz = await requireAccess(req, res);
  if (!authz) return;
  const storeIds = scopeStores(authz, res);
  if (!storeIds) return;
  try {
    res.json({
      groups: readableGroups(
        await listDunnItemSalesGroups(wantsXformityGroups(req)),
        storeIds,
      ),
    });
  } catch (error) {
    fail(res, error);
  }
}

export async function postDunnItemSalesGroup(
  req: Request,
  res: Response,
): Promise<void> {
  const authz = await requireAccess(req, res);
  if (!authz) return;
  try {
    requireMappedItems(req, req.body?.items);
    const defaults = defaultStoreSelection(req.body?.defaultStoreIds);
    if (defaults.length && !scopeStores(authz, res, defaults)) return;
    const { id, email } = auditUser(req, authz.user);
    const group = await createDunnItemSalesGroup(await sharedGroupInput(req), {
      id,
      email,
    });
    res.status(201).json({ group: readableGroups([group], defaults)[0] });
  } catch (error) {
    fail(res, error);
  }
}

export async function putDunnItemSalesGroup(
  req: Request,
  res: Response,
): Promise<void> {
  const authz = await requireAccess(req, res);
  if (!authz) return;
  try {
    const id = positiveInteger(req.params.id, "Group ID");
    const version = positiveInteger(req.body?.version, "Version");
    const defaults = defaultStoreSelection(req.body?.defaultStoreIds);
    const existing = await getDunnItemSalesGroup(id);
    requireMappedItems(req, existing.items);
    requireMappedItems(req, req.body?.items);
    const reporting = isAccessReportingContext();
    const allowed = reporting
      ? (authz.accessibleStoreIdNumsByBrand[BRAND] ?? [])
      : [];
    const added = defaults.filter(
      (storeId) => !existing.defaultStoreIds.includes(storeId),
    );
    const toCheck = reporting ? defaults : added;
    if (toCheck.length && !scopeStores(authz, res, toCheck)) return;
    // A reporting user only receives defaults for their own stores. Saving the
    // visible form must retain the other defaults, even when they remove all visible ones.
    const defaultStoreIds = reporting
      ? [
          ...defaults,
          ...existing.defaultStoreIds.filter((id) => !allowed.includes(id)),
        ]
      : defaults;
    const { id: actorId, email } = auditUser(req, authz.user);
    const input = await sharedGroupInput(req);
    const group = await updateDunnItemSalesGroup(
      id,
      version,
      reporting ? { ...input, defaultStoreIds } : input,
      { id: actorId, email },
    );
    res.json({ group: readableGroups([group], allowed)[0] });
  } catch (error) {
    fail(res, error);
  }
}

export async function deleteDunnItemSalesGroup(
  req: Request,
  res: Response,
): Promise<void> {
  const authz = await requireAccess(req, res);
  if (!authz) return;
  try {
    const id = positiveInteger(req.params.id, "Group ID");
    if (wantsXformityGroups(req))
      requireMappedItems(req, (await getDunnItemSalesGroup(id)).items);
    const group = await archiveDunnItemSalesGroup(
      id,
      positiveInteger(req.body?.version, "Version"),
      {
        id: auditUser(req, authz.user).id,
        email: auditUser(req, authz.user).email,
      },
    );
    res.json({ group });
  } catch (error) {
    fail(res, error);
  }
}

export async function getDunnItemSalesGroupAudit(
  req: Request,
  res: Response,
): Promise<void> {
  if (!(await requireAccess(req, res))) return;
  try {
    const groupValue = req.params.id ?? req.query.groupId;
    const groupId =
      groupValue === undefined ? null : positiveInteger(groupValue, "Group ID");
    const beforeId =
      req.query.beforeId === undefined
        ? undefined
        : positiveInteger(req.query.beforeId, "History cursor");
    const limit =
      req.query.limit === undefined
        ? 25
        : positiveInteger(req.query.limit, "History page size");
    if (limit > 100)
      throw new DunnItemSalesRepositoryError(
        "bad_request",
        "History page size cannot exceed 100.",
      );
    res.json(
      await listDunnItemSalesAudit(groupId, {
        beforeId,
        limit,
        ...(wantsXformityGroups(req) ? { xformityOnly: true } : {}),
      }),
    );
  } catch (error) {
    fail(res, error);
  }
}

export async function postDunnItemSalesCatalog(
  req: Request,
  res: Response,
): Promise<void> {
  const authz = await requireAccess(req, res);
  if (!authz) return;
  try {
    const storeIds = scopeStores(
      authz,
      res,
      storeSelection(req.body?.storeIds, false),
    );
    if (!storeIds) return;
    const search = req.body?.search;
    const ids = req.body?.ids;
    if (
      search !== undefined &&
      (typeof search !== "string" || search.length > 100)
    ) {
      throw new DunnItemSalesRepositoryError(
        "bad_request",
        "Search must be no more than 100 characters.",
      );
    }
    if (
      ids !== undefined &&
      (!Array.isArray(ids) ||
        ids.length > 250 ||
        ids.some((id: unknown) => typeof id !== "string" || id.length > 64))
    ) {
      throw new DunnItemSalesRepositoryError(
        "bad_request",
        "Paste no more than 250 item IDs.",
      );
    }
    const codeSystem = req.body?.codeSystem ?? "plum";
    if (codeSystem !== "plum" && codeSystem !== "xformity") {
      throw new DunnItemSalesRepositoryError(
        "bad_request",
        "Choose a valid item code system.",
      );
    }
    const lookup =
      itemSalesSource(req) === "xformity"
        ? searchBiItemSalesCatalog
        : codeSystem === "xformity"
          ? searchXformityCatalog
          : searchDunnItemSalesCatalog;
    res.json(await lookup({ storeIds, search, ids }));
  } catch (error) {
    fail(res, error);
  }
}

export async function postDunnItemSalesExport(
  req: Request,
  res: Response,
): Promise<void> {
  const incomingId = req.headers["x-request-id"];
  const requestId =
    typeof incomingId === "string" &&
    /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(incomingId)
      ? incomingId
      : randomUUID();
  res.setHeader("X-Request-Id", requestId);
  const canDeliver = createAccessDeliveryGuard(req);
  const authz = await requireAccess(req, res);
  if (!authz) return;
  const disconnect = new AbortController();
  const abort = () => disconnect.abort();
  res.once("close", abort);
  if (res.destroyed) abort();
  try {
    const storeIds = scopeStores(
      authz,
      res,
      storeSelection(req.body?.storeIds, true),
    );
    if (!storeIds) return;
    let items;
    let savedGroup: { id: number; version: number } | undefined;
    const referencesGroup =
      req.body?.groupId !== undefined || req.body?.groupVersion !== undefined;
    if (
      (isAccessReportingContext() || wantsXformityGroups(req)) &&
      (referencesGroup || !canPerformItemSalesAction(authz, "catalog.search"))
    ) {
      if (req.body?.items !== undefined) {
        throw new DunnItemSalesRepositoryError(
          "bad_request",
          "Choose an existing saved group; item substitutions are not permitted.",
        );
      }
      const groupId = positiveInteger(req.body?.groupId, "Saved group");
      const version = positiveInteger(
        req.body?.groupVersion,
        "Saved group version",
      );
      const group = await getDunnItemSalesGroup(groupId);
      if (group.archivedAt || group.version !== version) {
        throw new DunnItemSalesRepositoryError(
          "conflict",
          "The saved group changed. Reload it before exporting.",
        );
      }
      items = group.items;
      savedGroup = { id: group.id, version: group.version };
    } else {
      items = req.body?.items;
    }
    const source = itemSalesSource(req);
    const registry =
      source === "plum" ? await loadSelectionRegistry(items) : undefined;
    items =
      source === "xformity"
        ? validateBiItems(items)
        : normalizeDunnItemSelections(items, registry);
    requireMappedItems(req, items);
    if (items.length === 0)
      throw new DunnItemSalesRepositoryError(
        "bad_request",
        "Select at least one item to export.",
      );
    if (
      typeof req.body?.startDate !== "string" ||
      typeof req.body?.endDate !== "string"
    ) {
      throw new DunnItemSalesRepositoryError(
        "bad_request",
        "Start date and end date are required.",
      );
    }
    const stores = await listDunnItemSalesStores(storeIds);
    const input = {
      startDate: req.body.startDate,
      endDate: req.body.endDate,
      storeIds,
      items,
      storeNames: Object.fromEntries(
        stores.map((store) => [store.id, store.name]),
      ),
    };
    const result =
      source === "xformity"
        ? await buildBiItemSalesCsv(input, { signal: disconnect.signal })
        : await buildDunnItemSalesCsv(
            input,
            { requestId, savedGroup, signal: disconnect.signal },
            registry,
          );
    if (
      !(await canDeliver(res, async () => {
        if (!savedGroup) return true;
        try {
          const latest = await getDunnItemSalesGroup(savedGroup.id);
          return !latest.archivedAt && latest.version === savedGroup.version;
        } catch (error) {
          if (
            error instanceof DunnItemSalesRepositoryError &&
            error.code === "not_found"
          )
            return false;
          throw error;
        }
      }))
    )
      return;
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${result.filename.replace(/[^A-Za-z0-9_.-]/g, "_")}"`,
    );
    res.setHeader(
      "Cache-Control",
      authz.accessV2 ? "private, no-store" : "no-store",
    );
    res.setHeader("X-Export-Row-Count", String(result.rowCount));
    res.setHeader("X-Data-Available-Through", result.availableThrough ?? "");
    res.setHeader("X-Export-Generated-At", result.generatedAt);
    res.setHeader(
      "X-Export-Warnings",
      encodeURIComponent(JSON.stringify(result.warnings)),
    );
    res.send(result.csv);
  } catch (error) {
    if (disconnect.signal.aborted) {
      console.info(
        "[dunn/item-sales/export]",
        JSON.stringify({ requestId, stage: "client_disconnected" }),
      );
      return;
    }
    if (error instanceof AthenaQueryTimeoutError) {
      console.warn(
        "[dunn/item-sales/export]",
        JSON.stringify({
          requestId,
          stage: "athena_timeout",
          queryExecutionId: error.queryExecutionId,
          timeoutMs: error.timeoutMs,
        }),
      );
      res.status(504).json({
        error: "export_query_timeout",
        detail: `The export query timed out after ${error.timeoutMs / 1000} seconds. Choose fewer stores or a shorter date range and try again.`,
      });
      return;
    }
    console.warn(
      "[dunn/item-sales/export]",
      JSON.stringify({ requestId, stage: "failed" }),
    );
    fail(res, error);
  } finally {
    res.off("close", abort);
  }
}
