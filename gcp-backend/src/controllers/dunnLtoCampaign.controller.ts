import { auditUser } from "../services/auth/impersonation";
import type { Request, Response } from "express";

import {
  archiveDunnLtoCampaign,
  createDunnLtoCampaignDraft,
  DunnLtoCampaignRepositoryError,
  getDunnLtoCampaignDetail,
  getPublishedDunnLtoCampaign,
  listDunnLtoCampaignAdminSummaries,
  listPublishedDunnLtoCampaigns,
  publishDunnLtoCampaignRevision,
  saveDunnLtoCampaignDraft,
  type DunnLtoAliasStatus,
  type DunnLtoCampaignAliasInput,
  type DunnLtoCampaignDetail,
  type DunnLtoCampaignItemInput,
  type DunnLtoCampaignSummary,
} from "../repositories/dunnLtoCampaign.repo";
import {
  requireCapability,
  requireRequestAuthContext,
  type RequestAuthContext,
} from "../services/auth/authorization.service";
import {
  discoverDunnLtoMatches,
  DunnLtoCampaignValidationError,
  isValidYmd,
  preflightDunnLtoConfiguration,
  type DunnLtoDiscoveryMatch,
} from "../services/dunn/dunnLtoCampaign.service";
import { getDunnLtoReadiness } from "../services/dunn/dunnLtoReadiness.service";

const DUNN_BRAND_KEY = "dunn_brothers";
const CAMPAIGN_KEY_RE = /^[a-z0-9]+(?:_[a-z0-9]+)*$/;
const DISCOVERY_ITEM_BATCH_SIZE = 250;

type ApiCampaignStatus = "draft" | "published" | "archived";

function paramValue(value: unknown): string {
  return Array.isArray(value) ? String(value[0] ?? "") : String(value ?? "");
}

function safeCampaignKey(value: unknown): string | null {
  const key = paramValue(value);
  return key.length >= 3 && key.length <= 64 && CAMPAIGN_KEY_RE.test(key)
    ? key
    : null;
}

function apiStatus(summary: DunnLtoCampaignSummary): ApiCampaignStatus {
  if (summary.archivedAt) return "archived";
  return summary.revisionStatus === "draft" ? "draft" : "published";
}

function summaryResponse(summary: DunnLtoCampaignSummary) {
  return {
    key: summary.campaignKey,
    label: summary.label,
    description: summary.description ?? "",
    effectiveStartDate: summary.minDate,
    effectiveEndDate: summary.effectiveEndDate,
    status: apiStatus(summary),
    version: summary.revisionRowVersion,
    createdAt: summary.createdAt,
    updatedAt: summary.updatedAt,
    updatedByEmail: null,
    publishedAt: summary.publishedAt,
    publishedByEmail: null,
    archivedAt: summary.archivedAt,
    workbookItemCount: summary.expectedItemCount,
    approvedItemCount: summary.includedItemCount,
    approvedPairCount: summary.approvedAliasCount,
    pendingItemCount: summary.pendingItemCount,
    rejectedPairCount: summary.rejectedAliasCount,
  };
}

function campaignResponse(detail: DunnLtoCampaignDetail) {
  return {
    metadata: summaryResponse(detail),
    items: detail.items.map((item) => ({
      itemId: item.itemId,
      externalId: item.externalId,
      itemName: item.workbookItemName,
      variation: item.variation,
      exportItemName: item.outputItemName,
      categoryId: null,
      categoryName: null,
      newPrice: null,
      notes: null,
    })),
    matches: detail.items.flatMap((item) =>
      item.aliases.map((alias) => ({
        itemId: item.itemId,
        sourceItemId: alias.sourceItemId,
        buttonName: alias.buttonName,
        decision: alias.status,
        notes: alias.reviewNote,
        evidence: null,
      })),
    ),
  };
}

async function requireDunnLtoAdmin(
  req: Request,
  res: Response,
): Promise<RequestAuthContext | null> {
  const authz = await requireRequestAuthContext(req, res);
  if (!authz) return null;
  const capability = requireCapability(authz, "dunn.lto.manage");
  if (!capability.ok) {
    res.status(capability.status).json({
      error: capability.error,
      detail: capability.detail,
    });
    return null;
  }
  if (!authz.hasBrandAccess(DUNN_BRAND_KEY)) {
    res.status(403).json({
      error: "forbidden",
      detail: "Dunn Brothers brand access is required",
    });
    return null;
  }
  return authz;
}

function repositoryError(res: Response, error: unknown) {
  if (error instanceof DunnLtoCampaignRepositoryError) {
    const status =
      error.code === "not_found"
        ? 404
        : error.code === "conflict" || error.code === "invalid_state"
          ? 409
          : 400;
    return res.status(status).json({
      error: error.code,
      detail: error.message,
    });
  }
  if (error instanceof DunnLtoCampaignValidationError) {
    return res.status(400).json({
      error: "bad_request",
      detail: error.message,
    });
  }
  console.error("[dunn/lto-campaigns] request failed", error);
  return res.status(500).json({
    error: "internal_error",
    detail: "Unable to process the Dunn LTO campaign request.",
  });
}

function requireExpectedVersion(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new DunnLtoCampaignValidationError(
      "expectedVersion must be a positive integer",
    );
  }
  return parsed;
}

function hasUnsafeReasonCharacter(value: string): boolean {
  return Array.from(value).some((character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return (codePoint <= 0x1f && codePoint !== 0x0a) || codePoint === 0x7f;
  });
}

function requireReason(value: unknown): string {
  const reason = String(value ?? "").trim();
  if (
    reason.length < 10 ||
    reason.length > 500 ||
    hasUnsafeReasonCharacter(reason)
  ) {
    throw new DunnLtoCampaignValidationError(
      "reason must contain 10-500 safe characters",
    );
  }
  return reason;
}

function filenamePrefixForKey(campaignKey: string): string {
  return `Dunn_Brothers_${campaignKey}_LTO_Daily_Frequency`;
}

function draftItemsFromBody(
  body: Record<string, unknown>,
): DunnLtoCampaignItemInput[] {
  if (!Array.isArray(body.items) || !Array.isArray(body.matches)) {
    throw new DunnLtoCampaignValidationError(
      "items and matches must be arrays",
    );
  }
  const items = body.items.map((raw, index) => {
    if (!raw || typeof raw !== "object") {
      throw new DunnLtoCampaignValidationError(`items[${index}] is invalid`);
    }
    return raw as Record<string, unknown>;
  });
  const itemIds = new Set(items.map((item) => String(item.itemId ?? "")));
  const matches = body.matches.map((raw, index) => {
    if (!raw || typeof raw !== "object") {
      throw new DunnLtoCampaignValidationError(`matches[${index}] is invalid`);
    }
    const match = raw as Record<string, unknown>;
    const decision = match.decision;
    if (
      decision !== "pending" &&
      decision !== "approved" &&
      decision !== "rejected"
    ) {
      throw new DunnLtoCampaignValidationError(
        `matches[${index}].decision is invalid`,
      );
    }
    const itemId = String(match.itemId ?? "");
    return {
      itemId,
      sourceItemId:
        match.sourceItemId === undefined
          ? itemId
          : String(match.sourceItemId ?? ""),
      buttonName: String(match.buttonName ?? ""),
      decision: decision as DunnLtoAliasStatus,
      notes:
        match.notes === null || match.notes === undefined
          ? null
          : String(match.notes),
    };
  });
  matches.forEach((match, index) => {
    if (!itemIds.has(match.itemId)) {
      throw new DunnLtoCampaignValidationError(
        `matches[${index}].itemId must reference an item in the draft`,
      );
    }
  });

  return items.map((item, index) => {
    const itemId = String(item.itemId ?? "");
    const aliases = matches
      .filter((match) => match.itemId === itemId)
      .map(
        (match): DunnLtoCampaignAliasInput => ({
          sourceItemId: match.sourceItemId,
          buttonName: match.buttonName,
          status: match.decision,
          reviewNote: match.notes,
        }),
      );
    const hasApproved = aliases.some((alias) => alias.status === "approved");
    return {
      itemId,
      externalId:
        item.externalId === null || item.externalId === undefined
          ? null
          : String(item.externalId),
      workbookItemName: String(item.itemName ?? ""),
      variation:
        item.variation === null || item.variation === undefined
          ? null
          : String(item.variation),
      outputItemName: String(item.exportItemName ?? ""),
      inclusionStatus: hasApproved ? "included" : "pending",
      displayOrder: index + 1,
      aliases,
    };
  });
}

function requireMetadata(body: Record<string, unknown>) {
  if (!body.metadata || typeof body.metadata !== "object") {
    throw new DunnLtoCampaignValidationError("metadata is required");
  }
  const metadata = body.metadata as Record<string, unknown>;
  return {
    key: String(metadata.key ?? ""),
    label: String(metadata.label ?? ""),
    description: String(metadata.description ?? ""),
    effectiveStartDate: String(metadata.effectiveStartDate ?? ""),
    effectiveEndDate:
      metadata.effectiveEndDate === null ||
      metadata.effectiveEndDate === undefined ||
      metadata.effectiveEndDate === ""
        ? null
        : String(metadata.effectiveEndDate),
  };
}

async function loadCampaignOr404(
  campaignKey: string,
): Promise<DunnLtoCampaignDetail> {
  const detail = await getDunnLtoCampaignDetail({
    brandKey: DUNN_BRAND_KEY,
    campaignKey,
  });
  if (!detail) {
    throw new DunnLtoCampaignRepositoryError(
      "not_found",
      "Dunn LTO campaign was not found",
    );
  }
  return detail;
}

function preflightWindow(
  detail: DunnLtoCampaignDetail,
  latestCompleteDate: string | null,
) {
  if (!latestCompleteDate) {
    throw new DunnLtoCampaignRepositoryError(
      "invalid_state",
      "No complete Dunn business date is available for preflight",
    );
  }
  const endDate =
    detail.effectiveEndDate && detail.effectiveEndDate < latestCompleteDate
      ? detail.effectiveEndDate
      : latestCompleteDate;
  if (endDate < detail.minDate) {
    throw new DunnLtoCampaignRepositoryError(
      "invalid_state",
      "The campaign begins after the latest complete Dunn business date",
    );
  }
  return { startDate: detail.minDate, endDate };
}

function discoveryEvidence(match: DunnLtoDiscoveryMatch) {
  return {
    firstBusinessDate: match.firstBusinessDate,
    lastBusinessDate: match.lastBusinessDate,
    anyRows: match.rows,
    closedRows: match.rows,
    anyStores: match.stores,
    closedStores: match.stores,
    statusValues: ["Closed"],
    observedAt: new Date().toISOString(),
  };
}

async function runCampaignPreflight(detail: DunnLtoCampaignDetail) {
  const readiness = await getDunnLtoReadiness();
  const window = preflightWindow(detail, readiness.latestCompleteDate);
  const discoveryItemIds = [
    ...new Set(
      detail.items.flatMap((item) => [
        item.itemId,
        ...item.aliases.map((alias) => alias.sourceItemId),
      ]),
    ),
  ];
  const discovery: DunnLtoDiscoveryMatch[] = [];
  for (
    let offset = 0;
    offset < discoveryItemIds.length;
    offset += DISCOVERY_ITEM_BATCH_SIZE
  ) {
    discovery.push(
      ...(await discoverDunnLtoMatches({
        itemIds: discoveryItemIds.slice(
          offset,
          offset + DISCOVERY_ITEM_BATCH_SIZE,
        ),
        ...window,
        refresh: true,
      })),
    );
  }
  const result = preflightDunnLtoConfiguration({
    items: detail.items.map((item) => ({
      itemId: item.itemId,
      outputItemName: item.outputItemName,
      inclusionStatus: item.inclusionStatus,
      aliases: item.aliases.map((alias) => ({
        sourceItemId: alias.sourceItemId,
        buttonName: alias.buttonName,
        status: alias.status,
      })),
    })),
    discoveryMatches: discovery,
  });
  const netSales = result.pairs.reduce(
    (sum, pair) => sum + Number(pair.netSales || 0),
    0,
  );
  return {
    campaignKey: detail.campaignKey,
    version: detail.revisionRowVersion,
    configHash: result.configHash,
    status: result.status,
    generatedAt: new Date().toISOString(),
    effectiveStartDate: detail.minDate,
    effectiveEndDate: detail.effectiveEndDate,
    latestCompleteDate: readiness.latestCompleteDate,
    workbookItemCount: result.workbookItemCount,
    approvedItemCount: result.approvedItemCount,
    approvedPairCount: result.approvedPairCount,
    pendingItemCount: result.pendingItemCount,
    outputRows: result.pairs.reduce((sum, pair) => sum + pair.rows, 0),
    stores: result.pairs.reduce(
      (maximum, pair) => Math.max(maximum, pair.stores),
      0,
    ),
    quantity: result.pairs.reduce((sum, pair) => sum + pair.quantity, 0),
    netSales: netSales.toFixed(2),
    issues: result.issues,
    pairs: result.pairs.map((pair) => ({
      itemId: pair.itemId,
      buttonName: pair.buttonName,
      exportItemName: pair.outputItemName,
      firstBusinessDate: pair.firstBusinessDate,
      lastBusinessDate: pair.lastBusinessDate,
      rows: pair.rows,
      stores: pair.stores,
      quantity: pair.quantity,
      netSales: pair.netSales,
    })),
  };
}

export async function listDunnLtoExportCampaigns(req: Request, res: Response) {
  const authz = await requireRequestAuthContext(req, res);
  if (!authz) return;
  if (!authz.hasBrandAccess(DUNN_BRAND_KEY)) {
    return res.status(403).json({
      error: "forbidden",
      detail: "Dunn Brothers brand access is required",
    });
  }
  const access = requireCapability(authz, "dunn.lto.export");
  if (!access.ok) {
    return res.status(access.status).json({
      error: access.error,
      detail: access.detail,
    });
  }
  try {
    const campaigns = await listPublishedDunnLtoCampaigns(DUNN_BRAND_KEY);
    return res.status(200).json({
      campaigns: campaigns.map((campaign) => {
        const summary = summaryResponse(campaign);
        return {
          key: summary.key,
          label: summary.label,
          description: summary.description,
          effectiveStartDate: summary.effectiveStartDate,
          effectiveEndDate: summary.effectiveEndDate,
          workbookItemCount: summary.workbookItemCount,
          approvedItemCount: summary.approvedItemCount,
          approvedPairCount: summary.approvedPairCount,
          pendingItemCount: summary.pendingItemCount,
        };
      }),
    });
  } catch (error) {
    return repositoryError(res, error);
  }
}

export async function listDunnLtoCampaigns(req: Request, res: Response) {
  if (!(await requireDunnLtoAdmin(req, res))) return;
  try {
    const campaigns = await listDunnLtoCampaignAdminSummaries(DUNN_BRAND_KEY);
    return res.status(200).json({
      campaigns: campaigns.map(summaryResponse),
    });
  } catch (error) {
    return repositoryError(res, error);
  }
}

export async function getDunnLtoCampaign(req: Request, res: Response) {
  if (!(await requireDunnLtoAdmin(req, res))) return;
  const campaignKey = safeCampaignKey(req.params.campaignKey);
  if (!campaignKey) {
    return res.status(400).json({
      error: "bad_request",
      detail: "campaign key is invalid",
    });
  }
  try {
    return res.status(200).json({
      campaign: campaignResponse(await loadCampaignOr404(campaignKey)),
    });
  } catch (error) {
    return repositoryError(res, error);
  }
}

export async function createDunnLtoCampaign(req: Request, res: Response) {
  const authz = await requireDunnLtoAdmin(req, res);
  if (!authz) return;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const key = safeCampaignKey(body.key);
  if (!key) {
    return res.status(400).json({
      error: "bad_request",
      detail: "key must be a 3-64 character lowercase campaign key",
    });
  }
  try {
    const effectiveStartDate = String(body.effectiveStartDate ?? "");
    const effectiveEndDate =
      body.effectiveEndDate === null ||
      body.effectiveEndDate === undefined ||
      body.effectiveEndDate === ""
        ? null
        : String(body.effectiveEndDate);
    if (
      !isValidYmd(effectiveStartDate) ||
      (effectiveEndDate !== null && !isValidYmd(effectiveEndDate))
    ) {
      throw new DunnLtoCampaignValidationError(
        "effective dates must use valid YYYY-MM-DD values",
      );
    }
    const cloneFromKey =
      body.cloneFromKey === undefined || body.cloneFromKey === ""
        ? null
        : safeCampaignKey(body.cloneFromKey);
    if (body.cloneFromKey && !cloneFromKey) {
      throw new DunnLtoCampaignValidationError("cloneFromKey is invalid");
    }
    const cloneSource = cloneFromKey
      ? await getPublishedDunnLtoCampaign(DUNN_BRAND_KEY, cloneFromKey)
      : null;
    if (cloneFromKey && !cloneSource) {
      throw new DunnLtoCampaignRepositoryError(
        "not_found",
        "source campaign was not found or is not published",
      );
    }
    const created = await createDunnLtoCampaignDraft({
      brandKey: DUNN_BRAND_KEY,
      campaignKey: key,
      label: String(body.label ?? ""),
      description: String(body.description ?? ""),
      minDate: effectiveStartDate,
      effectiveEndDate,
      filenamePrefix: filenamePrefixForKey(key),
      createdByUserId: auditUser(req, authz.user).id,
      items: cloneSource
        ? cloneSource.items.map((item, index) => ({
            itemId: item.itemId,
            externalId: item.externalId,
            workbookItemName: item.workbookItemName,
            variation: item.variation,
            outputItemName: item.outputItemName,
            inclusionStatus: item.inclusionStatus,
            displayOrder: index + 1,
            aliases: item.aliases.map((alias) => ({
              sourceItemId: alias.sourceItemId,
              buttonName: alias.buttonName,
              status: alias.status,
              reviewNote: alias.reviewNote,
            })),
          }))
        : undefined,
    });
    return res.status(201).json({ campaign: campaignResponse(created) });
  } catch (error) {
    return repositoryError(res, error);
  }
}

export async function saveDunnLtoCampaign(req: Request, res: Response) {
  const authz = await requireDunnLtoAdmin(req, res);
  if (!authz) return;
  const campaignKey = safeCampaignKey(req.params.campaignKey);
  if (!campaignKey) {
    return res
      .status(400)
      .json({ error: "bad_request", detail: "invalid key" });
  }
  const body = (req.body ?? {}) as Record<string, unknown>;
  try {
    const current = await loadCampaignOr404(campaignKey);
    const expectedVersion = requireExpectedVersion(body.expectedVersion);
    if (current.revisionRowVersion !== expectedVersion) {
      throw new DunnLtoCampaignRepositoryError(
        "conflict",
        "campaign draft changed since it was loaded",
      );
    }
    const metadata = requireMetadata(body);
    if (metadata.key !== campaignKey) {
      throw new DunnLtoCampaignValidationError(
        "campaign key cannot be changed",
      );
    }
    const saved = await saveDunnLtoCampaignDraft({
      revisionId: current.revisionId,
      expectedRowVersion: expectedVersion,
      label: metadata.label,
      description: metadata.description,
      minDate: metadata.effectiveStartDate,
      effectiveEndDate: metadata.effectiveEndDate,
      filenamePrefix: current.filenamePrefix,
      items: draftItemsFromBody(body),
      updatedByUserId: auditUser(req, authz.user).id,
    });
    return res.status(200).json({ campaign: campaignResponse(saved) });
  } catch (error) {
    return repositoryError(res, error);
  }
}

export async function discoverDunnLtoCampaignMatches(
  req: Request,
  res: Response,
) {
  if (!(await requireDunnLtoAdmin(req, res))) return;
  const campaignKey = safeCampaignKey(req.params.campaignKey);
  if (!campaignKey) {
    return res
      .status(400)
      .json({ error: "bad_request", detail: "invalid key" });
  }
  const body = (req.body ?? {}) as Record<string, unknown>;
  try {
    const detail = await loadCampaignOr404(campaignKey);
    if (detail.revisionStatus !== "draft") {
      throw new DunnLtoCampaignRepositoryError(
        "invalid_state",
        "alias discovery is only available for draft revisions",
      );
    }
    if (!Array.isArray(body.itemIds)) {
      throw new DunnLtoCampaignValidationError("itemIds must be an array");
    }
    const savedIds = new Set(detail.items.map((item) => item.itemId));
    const requestedIds = [
      ...new Set(body.itemIds.map((itemId) => String(itemId))),
    ];
    if (
      requestedIds.length === 0 ||
      requestedIds.some((itemId) => !savedIds.has(itemId))
    ) {
      throw new DunnLtoCampaignValidationError(
        "discovery item IDs must belong to the saved campaign draft",
      );
    }
    const startDate = String(body.startDate ?? "");
    const endDate = String(body.endDate ?? "");
    if (!isValidYmd(startDate) || !isValidYmd(endDate) || startDate > endDate) {
      throw new DunnLtoCampaignValidationError(
        "startDate and endDate must be a valid ordered YYYY-MM-DD range",
      );
    }
    const readiness = await getDunnLtoReadiness();
    if (
      !readiness.latestCompleteDate ||
      endDate > readiness.latestCompleteDate
    ) {
      throw new DunnLtoCampaignRepositoryError(
        "invalid_state",
        readiness.latestCompleteDate
          ? `Discovery cannot go beyond ${readiness.latestCompleteDate}.`
          : "No complete Dunn business date is available for discovery.",
      );
    }
    const matches = await discoverDunnLtoMatches({
      itemIds: requestedIds,
      startDate,
      endDate,
    });
    return res.status(200).json({
      matches: matches.map((match) => ({
        itemId: match.itemId,
        buttonName: match.buttonName,
        evidence: discoveryEvidence(match),
      })),
    });
  } catch (error) {
    return repositoryError(res, error);
  }
}

export async function preflightDunnLtoCampaign(req: Request, res: Response) {
  if (!(await requireDunnLtoAdmin(req, res))) return;
  const campaignKey = safeCampaignKey(req.params.campaignKey);
  if (!campaignKey) {
    return res
      .status(400)
      .json({ error: "bad_request", detail: "invalid key" });
  }
  const body = (req.body ?? {}) as Record<string, unknown>;
  try {
    const detail = await loadCampaignOr404(campaignKey);
    if (
      detail.revisionRowVersion !== requireExpectedVersion(body.expectedVersion)
    ) {
      throw new DunnLtoCampaignRepositoryError(
        "conflict",
        "campaign changed since it was loaded",
      );
    }
    return res
      .status(200)
      .json({ preflight: await runCampaignPreflight(detail) });
  } catch (error) {
    return repositoryError(res, error);
  }
}

export async function publishDunnLtoCampaign(req: Request, res: Response) {
  const authz = await requireDunnLtoAdmin(req, res);
  if (!authz) return;
  const campaignKey = safeCampaignKey(req.params.campaignKey);
  if (!campaignKey) {
    return res
      .status(400)
      .json({ error: "bad_request", detail: "invalid key" });
  }
  const body = (req.body ?? {}) as Record<string, unknown>;
  try {
    const expectedVersion = requireExpectedVersion(body.expectedVersion);
    const reason = requireReason(body.reason);
    const detail = await loadCampaignOr404(campaignKey);
    if (
      detail.revisionStatus !== "draft" ||
      detail.revisionRowVersion !== expectedVersion
    ) {
      throw new DunnLtoCampaignRepositoryError(
        "conflict",
        "campaign draft changed since it was loaded",
      );
    }
    const preflight = await runCampaignPreflight(detail);
    if (preflight.status === "failed") {
      return res.status(422).json({
        error: "preflight_failed",
        detail: "Resolve preflight errors before publishing.",
        preflight,
      });
    }
    const published = await publishDunnLtoCampaignRevision({
      revisionId: detail.revisionId,
      expectedRowVersion: expectedVersion,
      publishedByUserId: auditUser(req, authz.user).id,
      reason,
    });
    return res.status(200).json({ campaign: campaignResponse(published) });
  } catch (error) {
    return repositoryError(res, error);
  }
}

export async function archiveDunnLtoCampaignController(
  req: Request,
  res: Response,
) {
  const authz = await requireDunnLtoAdmin(req, res);
  if (!authz) return;
  const campaignKey = safeCampaignKey(req.params.campaignKey);
  if (!campaignKey) {
    return res
      .status(400)
      .json({ error: "bad_request", detail: "invalid key" });
  }
  const body = (req.body ?? {}) as Record<string, unknown>;
  try {
    const expectedVersion = requireExpectedVersion(body.expectedVersion);
    const reason = requireReason(body.reason);
    const detail = await loadCampaignOr404(campaignKey);
    if (detail.revisionRowVersion !== expectedVersion) {
      throw new DunnLtoCampaignRepositoryError(
        "conflict",
        "campaign changed since it was loaded",
      );
    }
    await archiveDunnLtoCampaign({
      campaignId: detail.campaignId,
      expectedRowVersion: detail.campaignRowVersion,
      archivedByUserId: auditUser(req, authz.user).id,
      reason,
    });
    const archived = await loadCampaignOr404(campaignKey);
    return res.status(200).json({ campaign: campaignResponse(archived) });
  } catch (error) {
    return repositoryError(res, error);
  }
}
