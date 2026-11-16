import { auditUser } from "../services/auth/impersonation";
import { createAccessDeliveryGuard } from "../services/accessV2/delivery";
import { canReadAccessModule } from "../services/accessV2/readBoundary";
import type { Request, Response } from "express";

import {
  getCogsAttributionExclusions as getCogsAttributionExclusionsService,
  getCogsComboParents as getCogsComboParentsService,
  getCogsComboItemReceiptExamples as getCogsComboItemReceiptExamplesService,
  getCogsItems,
  removeCogsAttributionExclusion,
  removeCogsComboParent,
  getCogsMappingNotes,
  getCogsMappingReceiptExamples as getCogsMappingReceiptExamplesService,
  getCogsMappingsForReview,
  getCogsItemSummary,
  getCogsReceiptDetail as getCogsReceiptDetailService,
  getCogsReviewCandidates,
  getCogsStoreItems,
  getCogsStoreDay,
  getCogsUnmappedItems,
  linkCogsMappingsFromItem,
  resetCogsMappings,
  saveCogsAttributionExclusion,
  saveCogsComboParent,
  saveCogsCostVersion,
  saveCogsMappingNote,
  saveCogsMapping,
  CogsValidationError,
} from "../services/cogs/cogs.service";
import {
  requireCapability,
  requireRequestAuthContext,
  type RequestAuthContext,
  resolveScopedStoreIdNums,
} from "../services/auth/authorization.service";
import {
  enqueueCogsSalesSync,
  getCogsSalesSyncDashboard,
  refreshCogsSalesSyncScheduler,
  saveCogsSalesSyncSettings,
} from "../services/cogs/cogsSalesSyncScheduler.service";

type ParsedBody = Record<string, unknown>;

const BRAND_ALIASES: Record<string, string> = {
  rusty: "rusty_taco",
  rusty_taco: "rusty_taco",
  dunn: "dunn_brothers",
  dunn_brothers: "dunn_brothers",
};

function resolveBrandKey(rawBrand: unknown): string | null {
  const key = String(rawBrand ?? "")
    .trim()
    .toLowerCase();
  if (!key) return null;
  return BRAND_ALIASES[key] ?? key;
}

function parseStoreIds(raw: unknown): number[] | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const source = Array.isArray(raw) ? raw.join(",") : String(raw);
  const ids = source
    .split(",")
    .map((value) => Number.parseInt(value.trim(), 10))
    .filter((n) => Number.isFinite(n) && n > 0);

  return ids.length > 0 ? [...new Set(ids)].sort((a, b) => a - b) : undefined;
}

function parsePositiveInt(raw: unknown): number | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  const n = Number.parseInt(String(value ?? "").trim(), 10);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

function parseOptionalString(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  const value = String(Array.isArray(raw) ? raw[0] : raw).trim();
  return value.length > 0 ? value : null;
}

function parseOptionalNumber(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const value = Array.isArray(raw) ? raw[0] : raw;
  const n = Number(String(value).trim());
  if (!Number.isFinite(n)) return null;
  return n;
}

function parseOptionalBoolean(raw: unknown): boolean | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const value = String(Array.isArray(raw) ? raw[0] : raw)
    .trim()
    .toLowerCase();
  if (!value) return null;
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  return null;
}

async function requireCogsAdmin(req: Request, res: Response) {
  const authz = await requireRequestAuthContext(req, res);
  if (!authz) return null;
  const capability = requireCapability(authz, "rusty.plum.admin");
  if (!capability.ok) {
    res.status(capability.status).json({
      error: capability.error,
      detail: capability.detail,
    });
    return null;
  }
  return authz;
}

function requireRustyCogsBrand(
  rawBrand: unknown,
  res: Response,
): string | null {
  const brandKey = resolveBrandKey(rawBrand);
  if (brandKey !== "rusty_taco") {
    res.status(400).json({
      error: "bad_request",
      detail: "COGS Athena sync is currently available for Rusty Taco only",
    });
    return null;
  }
  return brandKey;
}

function parseRequiredYmd(raw: unknown, fieldName: string): string {
  const value = parseOptionalString(raw);
  if (!value) throw new CogsValidationError(`${fieldName} is required`);
  return value;
}

async function resolveBrandAndStoreScope(
  req: Request,
  res: Response,
  requestedStoreIds?: number[],
): Promise<{
  authz: RequestAuthContext;
  brandKey: string;
  storeIdNums: number[];
} | null> {
  const authz = await requireRequestAuthContext(req, res);
  if (!authz) return null;

  const capability = requireCapability(authz, "rusty.plum.admin");
  if (
    !capability.ok &&
    !canReadAccessModule("cogs-items", resolveBrandKey(req.params.brand) ?? "")
  ) {
    res.status(capability.status).json({
      error: capability.error,
      detail: capability.detail,
    });
    return null;
  }

  const brandKey = resolveBrandKey(req.params.brand);
  if (!brandKey) {
    res.status(400).json({
      error: "bad_request",
      detail: "brand path parameter is required",
    });
    return null;
  }

  const scoped = resolveScopedStoreIdNums(authz, brandKey, requestedStoreIds);
  if (!scoped.ok) {
    res.status(scoped.status).json({
      error: scoped.error,
      detail: scoped.detail,
    });
    return null;
  }

  return { authz, brandKey, storeIdNums: scoped.storeIds };
}

function parseBody(req: Request): ParsedBody {
  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return {};
  }
  return body as ParsedBody;
}

export async function getCogsUnmappedQueue(req: Request, res: Response) {
  try {
    const requestedStoreIds = parseStoreIds(req.query.storeIds);
    const scoped = await resolveBrandAndStoreScope(req, res, requestedStoreIds);
    if (!scoped) return;

    const limitRaw = parseOptionalNumber(req.query.limit);
    const minNetSalesCentsRaw = parseOptionalNumber(req.query.minNetSalesCents);
    const result = await getCogsUnmappedItems({
      brandKey: scoped.brandKey,
      storeIdNums: scoped.storeIdNums,
      startDate: parseOptionalString(req.query.startDate),
      endDate: parseOptionalString(req.query.endDate),
      sourceSystem: parseOptionalString(req.query.sourceSystem),
      salesSourceSystem: parseOptionalString(req.query.salesSourceSystem),
      minNetSalesCents: minNetSalesCentsRaw,
      limit: limitRaw,
    });

    return res.status(200).json({
      brand: result.brandKey,
      sourceSystem: result.sourceSystem,
      startDate: result.startDate,
      endDate: result.endDate,
      storeIds: scoped.storeIdNums,
      rows: result.rows,
    });
  } catch (error) {
    if (error instanceof CogsValidationError) {
      return res.status(400).json({
        error: "bad_request",
        detail: error.message,
      });
    }
    console.error("[cogs/unmapped-items]", error);
    return res.status(500).json({ error: "internal_error" });
  }
}

export async function getCogsItemsList(req: Request, res: Response) {
  try {
    const scoped = await resolveBrandAndStoreScope(req, res);
    if (!scoped) return;

    const limitRaw = parseOptionalNumber(req.query.limit);
    const result = await getCogsItems({
      brandKey: scoped.brandKey,
      search: parseOptionalString(req.query.q),
      limit: limitRaw,
      sourceSystem: parseOptionalString(req.query.sourceSystem),
      catalogVersion: parseOptionalString(req.query.catalogVersion),
    });

    return res.status(200).json({
      brand: result.brandKey,
      catalogVersion: result.catalogVersion,
      rows: result.rows,
    });
  } catch (error) {
    if (error instanceof CogsValidationError) {
      return res.status(400).json({
        error: "bad_request",
        detail: error.message,
      });
    }
    console.error("[cogs/items]", error);
    return res.status(500).json({ error: "internal_error" });
  }
}

export async function getCogsReviewCandidateQueue(req: Request, res: Response) {
  try {
    const requestedStoreIds = parseStoreIds(req.query.storeIds);
    const scoped = await resolveBrandAndStoreScope(req, res, requestedStoreIds);
    if (!scoped) return;

    const limitRaw = parseOptionalNumber(req.query.limit);
    const result = await getCogsReviewCandidates({
      brandKey: scoped.brandKey,
      storeIdNums: scoped.storeIdNums,
      startDate: parseOptionalString(req.query.startDate),
      endDate: parseOptionalString(req.query.endDate),
      sourceSystem: parseOptionalString(req.query.sourceSystem),
      salesSourceSystem: parseOptionalString(req.query.salesSourceSystem),
      isZeroSales: parseOptionalBoolean(req.query.isZeroSales),
      limit: limitRaw,
    });

    return res.status(200).json({
      brand: result.brandKey,
      sourceSystem: result.sourceSystem,
      startDate: result.startDate,
      endDate: result.endDate,
      storeIds: scoped.storeIdNums,
      rows: result.rows,
    });
  } catch (error) {
    if (error instanceof CogsValidationError) {
      return res.status(400).json({
        error: "bad_request",
        detail: error.message,
      });
    }
    console.error("[cogs/review-candidates]", error);
    return res.status(500).json({ error: "internal_error" });
  }
}

export async function getCogsMappingsList(req: Request, res: Response) {
  try {
    const requestedStoreIds = parseStoreIds(req.query.storeIds);
    const scoped = await resolveBrandAndStoreScope(req, res, requestedStoreIds);
    if (!scoped) return;

    const limitRaw = parseOptionalNumber(req.query.limit);
    const cogsItemIdRaw = parseOptionalNumber(req.query.cogsItemId);
    const statusRaw = parseOptionalString(req.query.status);
    const result = await getCogsMappingsForReview({
      brandKey: scoped.brandKey,
      storeIdNums: scoped.storeIdNums,
      sourceSystem: parseOptionalString(req.query.sourceSystem),
      salesSourceSystem: parseOptionalString(req.query.salesSourceSystem),
      startDate: parseOptionalString(req.query.startDate),
      endDate: parseOptionalString(req.query.endDate),
      cogsItemId: cogsItemIdRaw,
      status: statusRaw as "approved" | "unmapped" | "rejected" | null,
      limit: limitRaw,
    });

    return res.status(200).json({
      brand: result.brandKey,
      sourceSystem: result.sourceSystem,
      startDate: result.startDate,
      endDate: result.endDate,
      storeIds: scoped.storeIdNums,
      rows: result.rows,
    });
  } catch (error) {
    if (error instanceof CogsValidationError) {
      return res.status(400).json({
        error: "bad_request",
        detail: error.message,
      });
    }
    console.error("[cogs/mappings:list]", error);
    return res.status(500).json({ error: "internal_error" });
  }
}

export async function getCogsMappingNotesList(req: Request, res: Response) {
  try {
    const scoped = await resolveBrandAndStoreScope(req, res);
    if (!scoped) return;

    const limitRaw = parseOptionalNumber(req.query.limit);
    const result = await getCogsMappingNotes({
      brandKey: scoped.brandKey,
      sourceSystem: parseOptionalString(req.query.sourceSystem),
      limit: limitRaw,
    });

    return res.status(200).json({
      brand: result.brandKey,
      sourceSystem: result.sourceSystem,
      rows: result.rows,
    });
  } catch (error) {
    if (error instanceof CogsValidationError) {
      return res.status(400).json({
        error: "bad_request",
        detail: error.message,
      });
    }
    console.error("[cogs/mapping-notes:list]", error);
    return res.status(500).json({ error: "internal_error" });
  }
}

export async function getCogsAttributionExclusionsList(
  req: Request,
  res: Response,
) {
  try {
    const scoped = await resolveBrandAndStoreScope(req, res);
    if (!scoped) return;

    const limitRaw = parseOptionalNumber(req.query.limit);
    const result = await getCogsAttributionExclusionsService({
      brandKey: scoped.brandKey,
      sourceSystem: parseOptionalString(req.query.sourceSystem),
      limit: limitRaw,
    });

    return res.status(200).json({
      brand: result.brandKey,
      sourceSystem: result.sourceSystem,
      rows: result.rows,
    });
  } catch (error) {
    if (error instanceof CogsValidationError) {
      return res.status(400).json({
        error: "bad_request",
        detail: error.message,
      });
    }
    console.error("[cogs/attribution-exclusions:list]", error);
    return res.status(500).json({ error: "internal_error" });
  }
}

export async function getCogsComboParentsList(req: Request, res: Response) {
  try {
    const scoped = await resolveBrandAndStoreScope(req, res);
    if (!scoped) return;

    const limitRaw = parseOptionalNumber(req.query.limit);
    const result = await getCogsComboParentsService({
      brandKey: scoped.brandKey,
      sourceSystem: parseOptionalString(req.query.sourceSystem),
      limit: limitRaw,
    });

    return res.status(200).json({
      brand: result.brandKey,
      sourceSystem: result.sourceSystem,
      rows: result.rows,
    });
  } catch (error) {
    if (error instanceof CogsValidationError) {
      return res.status(400).json({
        error: "bad_request",
        detail: error.message,
      });
    }
    console.error("[cogs/combo-parents:list]", error);
    return res.status(500).json({ error: "internal_error" });
  }
}

export async function postCogsAttributionExclusion(
  req: Request,
  res: Response,
) {
  try {
    const scoped = await resolveBrandAndStoreScope(req, res);
    if (!scoped) return;

    const cap = requireCapability(scoped.authz, "rusty.plum.admin");
    if (!cap.ok) {
      return res.status(cap.status).json({
        error: cap.error,
        detail: cap.detail,
      });
    }

    const body = parseBody(req);
    const saved = await saveCogsAttributionExclusion({
      brandKey: scoped.brandKey,
      sourceSystem: parseOptionalString(body.sourceSystem),
      itemId: parseOptionalString(body.itemId),
      buttonName: String(body.buttonName ?? "").trim(),
      reason: parseOptionalString(body.reason),
      updatedByUserId: auditUser(req, scoped.authz.user).id,
    });

    return res.status(200).json({ ok: true, exclusion: saved });
  } catch (error) {
    if (error instanceof CogsValidationError) {
      return res.status(400).json({
        error: "bad_request",
        detail: error.message,
      });
    }
    console.error("[cogs/attribution-exclusions:save]", error);
    return res.status(500).json({ error: "internal_error" });
  }
}

export async function postCogsComboParent(req: Request, res: Response) {
  try {
    const scoped = await resolveBrandAndStoreScope(req, res);
    if (!scoped) return;

    const cap = requireCapability(scoped.authz, "rusty.plum.admin");
    if (!cap.ok) {
      return res.status(cap.status).json({
        error: cap.error,
        detail: cap.detail,
      });
    }

    const body = parseBody(req);
    const saved = await saveCogsComboParent({
      brandKey: scoped.brandKey,
      sourceSystem: parseOptionalString(body.sourceSystem),
      itemId: parseOptionalString(body.itemId),
      buttonName: String(body.buttonName ?? "").trim(),
      reason: parseOptionalString(body.reason),
      updatedByUserId: auditUser(req, scoped.authz.user).id,
    });

    return res.status(200).json({ ok: true, comboParent: saved });
  } catch (error) {
    if (error instanceof CogsValidationError) {
      return res.status(400).json({
        error: "bad_request",
        detail: error.message,
      });
    }
    console.error("[cogs/combo-parents:save]", error);
    return res.status(500).json({ error: "internal_error" });
  }
}

export async function deleteCogsAttributionExclusionEntry(
  req: Request,
  res: Response,
) {
  try {
    const scoped = await resolveBrandAndStoreScope(req, res);
    if (!scoped) return;

    const cap = requireCapability(scoped.authz, "rusty.plum.admin");
    if (!cap.ok) {
      return res.status(cap.status).json({
        error: cap.error,
        detail: cap.detail,
      });
    }

    const body = parseBody(req);
    const deleted = await removeCogsAttributionExclusion({
      brandKey: scoped.brandKey,
      sourceSystem: parseOptionalString(body.sourceSystem),
      itemId: parseOptionalString(body.itemId),
      buttonName: String(body.buttonName ?? "").trim(),
    });

    return res.status(200).json({
      ok: true,
      deleted,
    });
  } catch (error) {
    if (error instanceof CogsValidationError) {
      return res.status(400).json({
        error: "bad_request",
        detail: error.message,
      });
    }
    console.error("[cogs/attribution-exclusions:delete]", error);
    return res.status(500).json({ error: "internal_error" });
  }
}

export async function deleteCogsComboParentEntry(req: Request, res: Response) {
  try {
    const scoped = await resolveBrandAndStoreScope(req, res);
    if (!scoped) return;

    const cap = requireCapability(scoped.authz, "rusty.plum.admin");
    if (!cap.ok) {
      return res.status(cap.status).json({
        error: cap.error,
        detail: cap.detail,
      });
    }

    const body = parseBody(req);
    const deleted = await removeCogsComboParent({
      brandKey: scoped.brandKey,
      sourceSystem: parseOptionalString(body.sourceSystem),
      itemId: parseOptionalString(body.itemId),
      buttonName: String(body.buttonName ?? "").trim(),
    });

    return res.status(200).json({
      ok: true,
      deleted,
    });
  } catch (error) {
    if (error instanceof CogsValidationError) {
      return res.status(400).json({
        error: "bad_request",
        detail: error.message,
      });
    }
    console.error("[cogs/combo-parents:delete]", error);
    return res.status(500).json({ error: "internal_error" });
  }
}

export async function postCogsMappingNote(req: Request, res: Response) {
  try {
    const scoped = await resolveBrandAndStoreScope(req, res);
    if (!scoped) return;

    const body = parseBody(req);
    const saved = await saveCogsMappingNote({
      brandKey: scoped.brandKey,
      sourceSystem: parseOptionalString(body.sourceSystem),
      itemId: parseOptionalString(body.itemId),
      buttonName: String(body.buttonName ?? "").trim(),
      note:
        body.note === null || body.note === undefined ? "" : String(body.note),
      updatedByUserId: auditUser(req, scoped.authz.user).id,
    });

    return res.status(200).json({ ok: true, note: saved });
  } catch (error) {
    if (error instanceof CogsValidationError) {
      return res.status(400).json({
        error: "bad_request",
        detail: error.message,
      });
    }
    console.error("[cogs/mapping-notes:save]", error);
    return res.status(500).json({ error: "internal_error" });
  }
}

export async function getCogsMappingReceiptExamples(
  req: Request,
  res: Response,
) {
  try {
    const requestedStoreIds = parseStoreIds(req.query.storeIds);
    const scoped = await resolveBrandAndStoreScope(req, res, requestedStoreIds);
    if (!scoped) return;

    const buttonName = parseOptionalString(req.query.buttonName);
    if (!buttonName) {
      return res.status(400).json({
        error: "bad_request",
        detail: "buttonName query parameter is required",
      });
    }

    const itemId = parseOptionalString(req.query.itemId);
    const limitRaw = parseOptionalNumber(req.query.limit);
    const offsetRaw = parseOptionalNumber(req.query.offset);
    const result = await getCogsMappingReceiptExamplesService({
      brandKey: scoped.brandKey,
      storeIdNums: scoped.storeIdNums,
      sourceSystem: parseOptionalString(req.query.sourceSystem),
      startDate: parseRequiredYmd(req.query.startDate, "startDate"),
      endDate: parseRequiredYmd(req.query.endDate, "endDate"),
      itemId,
      buttonName,
      limit: limitRaw,
      offset: offsetRaw,
    });

    return res.status(200).json({
      brand: result.brandKey,
      sourceSystem: result.sourceSystem,
      startDate: result.startDate,
      endDate: result.endDate,
      itemId: result.itemId,
      buttonNameNorm: result.buttonNameNorm,
      storeIds: scoped.storeIdNums,
      rows: result.rows,
    });
  } catch (error) {
    if (error instanceof CogsValidationError) {
      return res.status(400).json({
        error: "bad_request",
        detail: error.message,
      });
    }
    console.error("[cogs/mapping-receipts]", error);
    return res.status(500).json({ error: "internal_error" });
  }
}

export async function getCogsComboItemReceiptExamples(
  req: Request,
  res: Response,
) {
  const canDeliver = createAccessDeliveryGuard(req);
  try {
    const requestedStoreIds = parseStoreIds(req.query.storeIds);
    const scoped = await resolveBrandAndStoreScope(req, res, requestedStoreIds);
    if (!scoped) return;

    const cogsItemId = parsePositiveInt(req.query.cogsItemId);
    if (!cogsItemId) {
      return res.status(400).json({
        error: "bad_request",
        detail: "cogsItemId query parameter is required",
      });
    }

    const limitRaw = parseOptionalNumber(req.query.limit);
    const offsetRaw = parseOptionalNumber(req.query.offset);
    const result = await getCogsComboItemReceiptExamplesService({
      brandKey: scoped.brandKey,
      storeIdNums: scoped.storeIdNums,
      sourceSystem: parseOptionalString(req.query.sourceSystem),
      startDate: parseRequiredYmd(req.query.startDate, "startDate"),
      endDate: parseRequiredYmd(req.query.endDate, "endDate"),
      cogsItemId,
      limit: limitRaw,
      offset: offsetRaw,
    });

    if (!(await canDeliver(res))) return;
    return res.status(200).json({
      brand: result.brandKey,
      sourceSystem: result.sourceSystem,
      startDate: result.startDate,
      endDate: result.endDate,
      cogsItemId: result.cogsItemId,
      storeIds: scoped.storeIdNums,
      rows: result.rows,
    });
  } catch (error) {
    if (error instanceof CogsValidationError) {
      return res.status(400).json({
        error: "bad_request",
        detail: error.message,
      });
    }
    console.error("[cogs/combo-item-receipts]", error);
    return res.status(500).json({ error: "internal_error" });
  }
}

export async function getCogsReceiptDetails(req: Request, res: Response) {
  const canDeliver = createAccessDeliveryGuard(req);
  try {
    const storeIdNum = parsePositiveInt(req.query.storeId);
    if (!storeIdNum) {
      return res.status(400).json({
        error: "bad_request",
        detail:
          "storeId query parameter is required and must be a positive integer",
      });
    }

    const scoped = await resolveBrandAndStoreScope(req, res, [storeIdNum]);
    if (!scoped) return;

    const receiptKey = parseOptionalString(req.query.receiptKey);
    if (!receiptKey) {
      return res.status(400).json({
        error: "bad_request",
        detail: "receiptKey query parameter is required",
      });
    }

    const businessDate = parseRequiredYmd(
      req.query.businessDate,
      "businessDate",
    );
    const result = await getCogsReceiptDetailService({
      brandKey: scoped.brandKey,
      storeIdNums: scoped.storeIdNums,
      sourceSystem: parseOptionalString(req.query.sourceSystem),
      businessDate,
      storeIdNum,
      receiptKey,
    });

    if (!(await canDeliver(res))) return;
    return res.status(200).json({
      brand: result.brandKey,
      sourceSystem: result.sourceSystem,
      businessDate: result.businessDate,
      storeId: result.storeIdNum,
      receiptKey: result.receiptKey,
      receipt: result.receipt,
    });
  } catch (error) {
    if (error instanceof CogsValidationError) {
      return res.status(400).json({
        error: "bad_request",
        detail: error.message,
      });
    }
    console.error("[cogs/receipt-details]", error);
    return res.status(500).json({ error: "internal_error" });
  }
}

export async function postCogsMappingsReset(req: Request, res: Response) {
  try {
    const scoped = await resolveBrandAndStoreScope(req, res);
    if (!scoped) return;

    const cap = requireCapability(scoped.authz, "rusty.plum.admin");
    if (!cap.ok) {
      return res.status(cap.status).json({
        error: cap.error,
        detail: cap.detail,
      });
    }

    const body = parseBody(req);
    const result = await resetCogsMappings({
      brandKey: scoped.brandKey,
      sourceSystem: parseOptionalString(body.sourceSystem),
    });

    return res.status(200).json({
      ok: true,
      brand: result.brandKey,
      sourceSystem: result.sourceSystem,
      deletedMappings: result.deletedMappings,
      deletedCogsFactRows: result.deletedCogsFactRows,
    });
  } catch (error) {
    if (error instanceof CogsValidationError) {
      return res.status(400).json({
        error: "bad_request",
        detail: error.message,
      });
    }
    console.error("[cogs/mappings:reset]", error);
    return res.status(500).json({ error: "internal_error" });
  }
}

export async function postCogsLinkItems(req: Request, res: Response) {
  try {
    const scoped = await resolveBrandAndStoreScope(req, res);
    if (!scoped) return;

    const cap = requireCapability(scoped.authz, "rusty.plum.admin");
    if (!cap.ok) {
      return res.status(cap.status).json({
        error: cap.error,
        detail: cap.detail,
      });
    }

    const body = parseBody(req);
    const sourceCogsItemId = parseOptionalNumber(body.sourceCogsItemId);
    const targetCogsItemId = parseOptionalNumber(body.targetCogsItemId);

    const result = await linkCogsMappingsFromItem({
      brandKey: scoped.brandKey,
      sourceSystemFrom: parseOptionalString(body.sourceSystemFrom),
      sourceSystemTo: parseOptionalString(body.sourceSystemTo),
      sourceCogsItemId: Number(sourceCogsItemId),
      targetCogsItemId: Number(targetCogsItemId),
      reviewedByUserId: auditUser(req, scoped.authz.user).id,
    });

    return res.status(200).json({
      ok: true,
      brand: result.brandKey,
      sourceSystemFrom: result.sourceSystemFrom,
      sourceSystemTo: result.sourceSystemTo,
      sourceCogsItemId: result.sourceCogsItemId,
      targetCogsItemId: result.targetCogsItemId,
      sourceRows: result.sourceRows,
      copiedRows: result.copiedRows,
    });
  } catch (error) {
    if (error instanceof CogsValidationError) {
      return res.status(400).json({
        error: "bad_request",
        detail: error.message,
      });
    }
    console.error("[cogs/mappings:link-items]", error);
    return res.status(500).json({ error: "internal_error" });
  }
}

export async function postCogsMapping(req: Request, res: Response) {
  try {
    const body = parseBody(req);
    const hasStoreIdNum =
      body.storeIdNum !== undefined &&
      body.storeIdNum !== null &&
      String(body.storeIdNum).trim() !== "";
    const storeIdNum = parsePositiveInt(body.storeIdNum);
    if (hasStoreIdNum && !storeIdNum) {
      return res.status(400).json({
        error: "bad_request",
        detail: "storeIdNum must be a positive integer",
      });
    }
    const requestedStoreIds = storeIdNum ? [storeIdNum] : undefined;

    const scoped = await resolveBrandAndStoreScope(req, res, requestedStoreIds);
    if (!scoped) return;

    const saved = await saveCogsMapping({
      brandKey: scoped.brandKey,
      sourceSystem: parseOptionalString(body.sourceSystem),
      storeIdNum,
      itemId: parseOptionalString(body.itemId),
      buttonName: String(body.buttonName ?? "").trim(),
      cogsItemId: parseOptionalNumber(body.cogsItemId),
      status: String(body.status ?? "unmapped") as
        | "approved"
        | "unmapped"
        | "rejected",
      confidence: parseOptionalNumber(body.confidence),
      firstSeenDate: parseOptionalString(body.firstSeenDate),
      lastSeenDate: parseOptionalString(body.lastSeenDate),
      reviewedByUserId: auditUser(req, scoped.authz.user).id,
    });

    return res.status(200).json({ ok: true, mapping: saved });
  } catch (error) {
    if (error instanceof CogsValidationError) {
      return res.status(400).json({
        error: "bad_request",
        detail: error.message,
      });
    }
    console.error("[cogs/mappings]", error);
    return res.status(500).json({ error: "internal_error" });
  }
}

export async function postCogsCost(req: Request, res: Response) {
  try {
    const body = parseBody(req);
    const hasStoreIdNum =
      body.storeIdNum !== undefined &&
      body.storeIdNum !== null &&
      String(body.storeIdNum).trim() !== "";
    const storeIdNum = parsePositiveInt(body.storeIdNum);
    if (hasStoreIdNum && !storeIdNum) {
      return res.status(400).json({
        error: "bad_request",
        detail: "storeIdNum must be a positive integer",
      });
    }
    const requestedStoreIds = storeIdNum ? [storeIdNum] : undefined;

    const scoped = await resolveBrandAndStoreScope(req, res, requestedStoreIds);
    if (!scoped) return;

    const saved = await saveCogsCostVersion({
      brandKey: scoped.brandKey,
      cogsItemId: Number(body.cogsItemId),
      storeIdNum,
      costCents: Number(body.costCents),
      effectiveStart: parseRequiredYmd(body.effectiveStart, "effectiveStart"),
      source: parseOptionalString(body.source),
      notes: parseOptionalString(body.notes),
      createdByUserId: auditUser(req, scoped.authz.user).id,
    });

    return res.status(200).json({ ok: true, cost: saved });
  } catch (error) {
    if (error instanceof CogsValidationError) {
      return res.status(400).json({
        error: "bad_request",
        detail: error.message,
      });
    }
    console.error("[cogs/costs]", error);
    return res.status(500).json({ error: "internal_error" });
  }
}

export async function getCogsStoreDayMetrics(req: Request, res: Response) {
  try {
    const requestedStoreIds = parseStoreIds(req.query.storeIds);
    const scoped = await resolveBrandAndStoreScope(req, res, requestedStoreIds);
    if (!scoped) return;

    const result = await getCogsStoreDay({
      brandKey: scoped.brandKey,
      sourceSystem: parseOptionalString(req.query.sourceSystem),
      startDate: parseRequiredYmd(req.query.startDate, "startDate"),
      endDate: parseRequiredYmd(req.query.endDate, "endDate"),
      storeIdNums: scoped.storeIdNums,
    });

    return res.status(200).json({
      brand: result.brandKey,
      sourceSystem: result.sourceSystem,
      startDate: result.startDate,
      endDate: result.endDate,
      storeIds: scoped.storeIdNums,
      summary: result.summary,
      byDay: result.byDay,
      byStore: result.byStore,
    });
  } catch (error) {
    if (error instanceof CogsValidationError) {
      return res.status(400).json({
        error: "bad_request",
        detail: error.message,
      });
    }
    console.error("[cogs/store-day]", error);
    return res.status(500).json({ error: "internal_error" });
  }
}

export async function getCogsStoreItemMetrics(req: Request, res: Response) {
  const canDeliver = createAccessDeliveryGuard(req);
  try {
    const storeIdNum = parsePositiveInt(req.query.storeId);
    if (!storeIdNum) {
      return res.status(400).json({
        error: "bad_request",
        detail:
          "storeId query parameter is required and must be a positive integer",
      });
    }

    const scoped = await resolveBrandAndStoreScope(req, res, [storeIdNum]);
    if (!scoped) return;

    const result = await getCogsStoreItems({
      brandKey: scoped.brandKey,
      sourceSystem: parseOptionalString(req.query.sourceSystem),
      salesSourceSystem: parseOptionalString(req.query.salesSourceSystem),
      startDate: parseRequiredYmd(req.query.startDate, "startDate"),
      endDate: parseRequiredYmd(req.query.endDate, "endDate"),
      storeIdNum,
    });

    if (!(await canDeliver(res))) return;
    return res.status(200).json({
      brand: result.brandKey,
      sourceSystem: result.sourceSystem,
      startDate: result.startDate,
      endDate: result.endDate,
      storeId: result.storeIdNum,
      rows: result.rows,
    });
  } catch (error) {
    if (error instanceof CogsValidationError) {
      return res.status(400).json({
        error: "bad_request",
        detail: error.message,
      });
    }
    console.error("[cogs/store-items]", error);
    return res.status(500).json({ error: "internal_error" });
  }
}

export async function getCogsItemSummaryMetrics(req: Request, res: Response) {
  try {
    const requestedStoreIds = parseStoreIds(req.query.storeIds);
    const scoped = await resolveBrandAndStoreScope(req, res, requestedStoreIds);
    if (!scoped) return;

    const cogsItemId = parsePositiveInt(req.query.cogsItemId);
    if (!cogsItemId) {
      return res.status(400).json({
        error: "bad_request",
        detail:
          "cogsItemId query parameter is required and must be a positive integer",
      });
    }

    const result = await getCogsItemSummary({
      brandKey: scoped.brandKey,
      sourceSystem: parseOptionalString(req.query.sourceSystem),
      salesSourceSystem: parseOptionalString(req.query.salesSourceSystem),
      startDate: parseRequiredYmd(req.query.startDate, "startDate"),
      endDate: parseRequiredYmd(req.query.endDate, "endDate"),
      storeIdNums: scoped.storeIdNums,
      cogsItemId,
    });

    return res.status(200).json({
      brand: result.brandKey,
      sourceSystem: result.sourceSystem,
      startDate: result.startDate,
      endDate: result.endDate,
      cogsItemId: result.cogsItemId,
      storeIds: scoped.storeIdNums,
      summary: result.summary,
    });
  } catch (error) {
    if (error instanceof CogsValidationError) {
      return res.status(400).json({
        error: "bad_request",
        detail: error.message,
      });
    }
    console.error("[cogs/item-summary]", error);
    return res.status(500).json({ error: "internal_error" });
  }
}

export async function getCogsSalesSyncAdmin(req: Request, res: Response) {
  try {
    const authz = await requireCogsAdmin(req, res);
    if (!authz) return;
    const brandKey = requireRustyCogsBrand(req.params.brand, res);
    if (!brandKey) return;
    if (!authz.hasBrandAccess(brandKey)) {
      return res.status(403).json({
        error: "forbidden",
        detail: `no access to brand: ${brandKey ?? "unknown"}`,
      });
    }
    return res.status(200).json(await getCogsSalesSyncDashboard(brandKey));
  } catch (error) {
    console.error("[cogs/sync-admin:get]", error);
    return res.status(500).json({ error: "internal_error" });
  }
}

export async function putCogsSalesSyncAdmin(req: Request, res: Response) {
  try {
    const authz = await requireCogsAdmin(req, res);
    if (!authz) return;
    const brandKey = requireRustyCogsBrand(req.params.brand, res);
    if (!brandKey) return;
    if (!authz.hasBrandAccess(brandKey)) {
      return res.status(403).json({
        error: "forbidden",
        detail: `no access to brand: ${brandKey ?? "unknown"}`,
      });
    }
    const body = (req.body ?? {}) as ParsedBody;
    const scheduleEnabled = parseOptionalBoolean(body.scheduleEnabled);
    const lookbackDays = parsePositiveInt(body.lookbackDays);
    const alertRecipients = Array.isArray(body.alertRecipients)
      ? body.alertRecipients
      : null;
    if (
      scheduleEnabled === null ||
      lookbackDays === null ||
      alertRecipients === null
    ) {
      return res.status(400).json({
        error: "bad_request",
        detail:
          "scheduleEnabled, lookbackDays, and alertRecipients are required",
      });
    }
    const settings = await saveCogsSalesSyncSettings({
      brandKey,
      scheduleEnabled,
      scheduleTimeLocal: String(body.scheduleTimeLocal ?? ""),
      scheduleTimezone: String(body.scheduleTimezone ?? ""),
      lookbackDays,
      alertRecipients,
      updatedByUserId: auditUser(req, authz.user).id,
    });
    void refreshCogsSalesSyncScheduler("settings_update");
    return res.status(200).json({ settings });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.error("[cogs/sync-admin:put]", error);
    return res.status(400).json({ error: "bad_request", detail });
  }
}

export async function postCogsSalesSyncRun(req: Request, res: Response) {
  try {
    const authz = await requireCogsAdmin(req, res);
    if (!authz) return;
    const brandKey = requireRustyCogsBrand(req.params.brand, res);
    if (!brandKey) return;
    if (!authz.hasBrandAccess(brandKey)) {
      return res.status(403).json({
        error: "forbidden",
        detail: `no access to brand: ${brandKey ?? "unknown"}`,
      });
    }
    const body = (req.body ?? {}) as ParsedBody;
    const startDate = String(body.startDate ?? "").trim();
    const endDate = String(body.endDate ?? "").trim();
    const run = await enqueueCogsSalesSync({
      brandKey,
      triggerType: body.triggerType === "backfill" ? "backfill" : "manual",
      startDate,
      endDate,
      requestedByUserId: auditUser(req, authz.user).id,
      requestedByEmail: auditUser(req, authz.user).email,
    });
    return res.status(202).json({ run });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.error("[cogs/sync-admin:run]", error);
    const status = detail.includes("already running") ? 409 : 400;
    return res.status(status).json({ error: "bad_request", detail });
  }
}
