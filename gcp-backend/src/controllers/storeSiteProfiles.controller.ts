import { auditUser } from "../services/auth/impersonation";
import { canReadAccessModule } from "../services/accessV2/readBoundary";
import type { Request, Response } from "express";
import { pool } from "../config/db";
import {
  getCurrentAndFutureStoreRatePeriods,
  getUserAccessibleStores,
  getUserAccessibleStoresWithSiteProfile,
  upsertStoreSiteProfile,
  upsertStoreSiteProfileTags,
  upsertStoreRateWithEffectiveDate,
  type DbStoreRatePeriod,
} from "../repositories/stores.repo";
import {
  requireCapability,
  requireRequestAuthContext,
  resolveScopedStoreIdNums,
} from "../services/auth/authorization.service";

const MAX_STORE_TAGS = 25;
const MAX_STORE_TAG_LENGTH = 50;

class StoreSiteProfileValidationError extends Error {}

function parseBrandKey(q: unknown): string | null {
  if (!q) return null;
  const raw = Array.isArray(q) ? q[0] : q;
  const value = String(raw).trim();
  return value.length > 0 ? value : null;
}

function nullableText(
  value: unknown,
  field: string,
  maxLen = 500,
): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") {
    throw new Error(`${field} must be a string`);
  }
  const normalized = value.trim();
  if (!normalized) return null;
  if (normalized.length > maxLen) {
    throw new Error(`${field} exceeds maximum length (${maxLen})`);
  }
  return normalized;
}

function nullableInt(value: unknown, field: string): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? Number(value.trim())
        : NaN;
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) {
    throw new Error(`${field} must be a non-negative integer`);
  }
  return n;
}

function nullableBool(value: unknown, field: string): boolean | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true" || normalized === "yes") return true;
    if (normalized === "false" || normalized === "no") return false;
  }
  throw new Error(`${field} must be true/false`);
}

function nullableRateDecimal(value: unknown, field: string): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? Number(value.trim())
        : NaN;
  if (!Number.isFinite(n) || n < 0 || n > 1) {
    throw new Error(`${field} must be a decimal between 0 and 1`);
  }
  return n;
}

function nullableDateYmd(value: unknown, field: string): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string") {
    throw new Error(`${field} must be a YYYY-MM-DD date string`);
  }
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    throw new Error(`${field} must be YYYY-MM-DD`);
  }
  const parsed = new Date(`${trimmed}T00:00:00Z`);
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== trimmed
  ) {
    throw new Error(`${field} must be a valid calendar date`);
  }
  return trimmed;
}

function currentDateYmd(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function parseStoreTags(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw new StoreSiteProfileValidationError("tags must be an array");
  }
  if (value.length > MAX_STORE_TAGS) {
    throw new StoreSiteProfileValidationError(
      `tags cannot contain more than ${MAX_STORE_TAGS} values`,
    );
  }

  const tags: string[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < value.length; index += 1) {
    const rawTag = value[index];
    if (typeof rawTag !== "string") {
      throw new StoreSiteProfileValidationError(
        `tags[${index}] must be a string`,
      );
    }
    const tag = rawTag.trim();
    if (!tag) {
      throw new StoreSiteProfileValidationError(
        `tags[${index}] cannot be empty`,
      );
    }
    if (tag.length > MAX_STORE_TAG_LENGTH) {
      throw new StoreSiteProfileValidationError(
        `tags[${index}] exceeds maximum length (${MAX_STORE_TAG_LENGTH})`,
      );
    }

    const normalized = tag.toLowerCase();
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    tags.push(tag);
  }
  return tags;
}

function groupRatePeriodsByStore(rows: DbStoreRatePeriod[]) {
  const grouped = new Map<
    number,
    Array<{
      kind: "royalty" | "adFund";
      rateBps: number;
      effectiveStartDate: string;
      effectiveEndDate: string | null;
      status: "current" | "scheduled";
    }>
  >();

  for (const row of rows) {
    const storeId = Number(row.store_id);
    const periods = grouped.get(storeId) ?? [];
    periods.push({
      kind: row.rate_kind,
      rateBps: Number(row.rate_bps),
      effectiveStartDate: row.effective_start_date,
      effectiveEndDate: row.effective_end_date,
      status: row.is_current ? "current" : "scheduled",
    });
    grouped.set(storeId, periods);
  }

  return grouped;
}

export async function getStoreSiteProfiles(req: Request, res: Response) {
  const authz = await requireRequestAuthContext(req, res);
  if (!authz) return;

  const brandKey = parseBrandKey(req.query.brand);
  if (!brandKey) {
    return res.status(400).json({ error: "brand query parameter required" });
  }

  const scoped = resolveScopedStoreIdNums(authz, brandKey);
  if (!scoped.ok) {
    return res.status(scoped.status).json({
      error: scoped.error,
      detail: scoped.detail,
    });
  }

  if (
    !authz.user.franchisee_id &&
    !canReadAccessModule("store-profiles", brandKey)
  ) {
    return res.status(403).json({ error: "forbidden" });
  }

  const rows = await getUserAccessibleStoresWithSiteProfile(
    authz.user.franchisee_id ?? 0,
    brandKey,
  );
  const ratePeriodsByStore = groupRatePeriodsByStore(
    await getCurrentAndFutureStoreRatePeriods(
      rows.map((row) => Number(row.id)),
      brandKey,
    ),
  );
  const canEdit = authz.hasCapability("store_profiles.edit");
  const canEditTags = authz.hasCapability("store_profiles.tags.edit");

  return res.json({
    brand: brandKey,
    canEdit,
    canEditTags,
    profiles: rows.map((r) => ({
      storeId: Number(r.id),
      storeKey: r.store_key,
      brandKey: r.brand_key,
      displayName: r.display_name,
      ownerFranchiseeId: Number(r.owner_franchisee_id),
      isActive: r.is_active,
      comp: r.comp,
      address: r.address,
      areaSqft: r.area_sqft,
      realEstateType: r.real_estate_type,
      serviceBarModel: r.service_bar_model,
      hasDriveThrough: r.has_drive_through,
      parkingSpotsCount: r.parking_spots_count,
      parkingSpotsRaw: r.parking_spots_raw,
      hasPatio: r.has_patio,
      seatsInterior: r.seats_interior,
      seatsPatio: r.seats_patio,
      notes: r.notes,
      tags: Array.isArray(r.tags) ? r.tags : [],
      royaltyRate: r.royalty_rate,
      adFundRate: r.ad_fund_rate,
      ratePeriods: ratePeriodsByStore.get(Number(r.id)) ?? [],
      updatedAt: r.profile_updated_at,
    })),
  });
}

export async function putStoreSiteProfile(req: Request, res: Response) {
  const authz = await requireRequestAuthContext(req, res);
  if (!authz) return;

  const storeId = Number(req.params.storeId);
  if (!Number.isInteger(storeId) || storeId <= 0) {
    return res.status(400).json({ error: "invalid storeId path parameter" });
  }

  const brandKey = parseBrandKey(req.body?.brandKey);
  if (!brandKey) {
    return res
      .status(400)
      .json({ error: "brandKey is required in request body" });
  }

  const cap = requireCapability(authz, "store_profiles.edit");
  if (!cap.ok) {
    return res.status(cap.status).json({
      error: cap.error,
      detail: cap.detail,
    });
  }

  const scoped = resolveScopedStoreIdNums(authz, brandKey);
  if (!scoped.ok) {
    return res.status(scoped.status).json({
      error: scoped.error,
      detail: scoped.detail,
    });
  }

  if (!authz.user.franchisee_id) {
    return res.status(403).json({ error: "forbidden" });
  }

  const accessibleStores = await getUserAccessibleStores(
    authz.user.franchisee_id,
    brandKey,
  );
  const targetStore = accessibleStores.find((s) => Number(s.id) === storeId);
  if (!targetStore) {
    return res
      .status(403)
      .json({ error: "store not accessible for this brand" });
  }

  try {
    const royaltyRate = nullableRateDecimal(
      req.body?.royaltyRate,
      "royaltyRate",
    );
    const adFundRate = nullableRateDecimal(req.body?.adFundRate, "adFundRate");
    const rateEffectiveDate =
      nullableDateYmd(req.body?.rateEffectiveDate, "rateEffectiveDate") ??
      currentDateYmd();

    const client = await pool.connect();
    let saved: Awaited<ReturnType<typeof upsertStoreSiteProfile>> | null = null;
    try {
      await client.query("BEGIN");
      const tags = parseStoreTags(req.body?.tags);

      saved = await upsertStoreSiteProfile(
        {
          storeId,
          updatedByUserId: auditUser(req, authz.user).id,
          address: nullableText(req.body?.address, "address", 1000),
          areaSqft: nullableInt(req.body?.areaSqft, "areaSqft"),
          realEstateType: nullableText(
            req.body?.realEstateType,
            "realEstateType",
            200,
          ),
          serviceBarModel: nullableText(
            req.body?.serviceBarModel,
            "serviceBarModel",
            200,
          ),
          hasDriveThrough: nullableBool(
            req.body?.hasDriveThrough,
            "hasDriveThrough",
          ),
          parkingSpotsCount: nullableInt(
            req.body?.parkingSpotsCount,
            "parkingSpotsCount",
          ),
          parkingSpotsRaw: nullableText(
            req.body?.parkingSpotsRaw,
            "parkingSpotsRaw",
            100,
          ),
          hasPatio: nullableBool(req.body?.hasPatio, "hasPatio"),
          seatsInterior: nullableInt(req.body?.seatsInterior, "seatsInterior"),
          seatsPatio: nullableInt(req.body?.seatsPatio, "seatsPatio"),
          notes: nullableText(req.body?.notes, "notes", 5000),
          tags,
        },
        client,
      );

      if (royaltyRate !== null) {
        await upsertStoreRateWithEffectiveDate(
          {
            brandKey,
            storeKey: targetStore.store_key,
            kind: "royalty",
            rateBps: Math.round(royaltyRate * 10000),
            effectiveStartDate: rateEffectiveDate,
            changedByUserId: auditUser(req, authz.user).id,
          },
          client,
        );
      }

      if (adFundRate !== null) {
        await upsertStoreRateWithEffectiveDate(
          {
            brandKey,
            storeKey: targetStore.store_key,
            kind: "adFund",
            rateBps: Math.round(adFundRate * 10000),
            effectiveStartDate: rateEffectiveDate,
            changedByUserId: auditUser(req, authz.user).id,
          },
          client,
        );
      }

      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }

    if (!saved) {
      throw new Error("failed to save store site profile");
    }

    const refreshedProfiles = await getUserAccessibleStoresWithSiteProfile(
      authz.user.franchisee_id,
      brandKey,
    );
    const refreshed = refreshedProfiles.find((r) => Number(r.id) === storeId);
    const ratePeriodsByStore = groupRatePeriodsByStore(
      await getCurrentAndFutureStoreRatePeriods([storeId], brandKey),
    );

    return res.json({
      ok: true,
      brand: brandKey,
      profile: {
        storeId,
        storeKey: targetStore.store_key,
        brandKey: targetStore.brand_key,
        displayName: targetStore.display_name,
        ownerFranchiseeId: Number(targetStore.owner_franchisee_id),
        isActive: targetStore.is_active,
        comp: targetStore.comp,
        address: refreshed?.address ?? saved.address,
        areaSqft: refreshed?.area_sqft ?? saved.area_sqft,
        realEstateType: refreshed?.real_estate_type ?? saved.real_estate_type,
        serviceBarModel:
          refreshed?.service_bar_model ?? saved.service_bar_model,
        hasDriveThrough:
          refreshed?.has_drive_through ?? saved.has_drive_through,
        parkingSpotsCount:
          refreshed?.parking_spots_count ?? saved.parking_spots_count,
        parkingSpotsRaw:
          refreshed?.parking_spots_raw ?? saved.parking_spots_raw,
        hasPatio: refreshed?.has_patio ?? saved.has_patio,
        seatsInterior: refreshed?.seats_interior ?? saved.seats_interior,
        seatsPatio: refreshed?.seats_patio ?? saved.seats_patio,
        notes: refreshed?.notes ?? saved.notes,
        tags: Array.isArray(refreshed?.tags)
          ? refreshed.tags
          : Array.isArray(saved.tags)
            ? saved.tags
            : [],
        royaltyRate: refreshed?.royalty_rate ?? null,
        adFundRate: refreshed?.ad_fund_rate ?? null,
        ratePeriods: ratePeriodsByStore.get(storeId) ?? [],
        updatedAt: refreshed?.profile_updated_at ?? saved.updated_at,
      },
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "failed to update store profile";
    return res.status(400).json({ error: message });
  }
}

/** PUT /api/store-site-profiles/:storeId/tags */
export async function putStoreSiteProfileTags(req: Request, res: Response) {
  const authz = await requireRequestAuthContext(req, res);
  if (!authz) return;

  const storeId = Number(req.params.storeId);
  if (!Number.isInteger(storeId) || storeId <= 0) {
    return res.status(400).json({ error: "invalid storeId path parameter" });
  }

  const brandKey = parseBrandKey(req.body?.brandKey);
  if (!brandKey) {
    return res
      .status(400)
      .json({ error: "brandKey is required in request body" });
  }

  const cap = requireCapability(authz, "store_profiles.tags.edit");
  if (!cap.ok) {
    return res.status(cap.status).json({
      error: cap.error,
      detail: cap.detail,
    });
  }

  const scoped = resolveScopedStoreIdNums(authz, brandKey);
  if (!scoped.ok) {
    return res.status(scoped.status).json({
      error: scoped.error,
      detail: scoped.detail,
    });
  }

  if (!authz.user.franchisee_id) {
    return res.status(403).json({ error: "forbidden" });
  }

  const accessibleStores = await getUserAccessibleStores(
    authz.user.franchisee_id,
    brandKey,
  );
  const targetStore = accessibleStores.find((s) => Number(s.id) === storeId);
  if (!targetStore) {
    return res
      .status(403)
      .json({ error: "store not accessible for this brand" });
  }

  try {
    const tags = parseStoreTags(req.body?.tags);
    const saved = await upsertStoreSiteProfileTags({
      storeId,
      updatedByUserId: auditUser(req, authz.user).id,
      tags,
    });

    const refreshedProfiles = await getUserAccessibleStoresWithSiteProfile(
      authz.user.franchisee_id,
      brandKey,
    );
    const refreshed = refreshedProfiles.find((r) => Number(r.id) === storeId);
    const ratePeriodsByStore = groupRatePeriodsByStore(
      await getCurrentAndFutureStoreRatePeriods([storeId], brandKey),
    );

    return res.json({
      ok: true,
      brand: brandKey,
      profile: {
        storeId,
        storeKey: targetStore.store_key,
        brandKey: targetStore.brand_key,
        displayName: targetStore.display_name,
        ownerFranchiseeId: Number(targetStore.owner_franchisee_id),
        isActive: targetStore.is_active,
        comp: targetStore.comp,
        address: refreshed?.address ?? saved.address,
        areaSqft: refreshed?.area_sqft ?? saved.area_sqft,
        realEstateType: refreshed?.real_estate_type ?? saved.real_estate_type,
        serviceBarModel:
          refreshed?.service_bar_model ?? saved.service_bar_model,
        hasDriveThrough:
          refreshed?.has_drive_through ?? saved.has_drive_through,
        parkingSpotsCount:
          refreshed?.parking_spots_count ?? saved.parking_spots_count,
        parkingSpotsRaw:
          refreshed?.parking_spots_raw ?? saved.parking_spots_raw,
        hasPatio: refreshed?.has_patio ?? saved.has_patio,
        seatsInterior: refreshed?.seats_interior ?? saved.seats_interior,
        seatsPatio: refreshed?.seats_patio ?? saved.seats_patio,
        notes: refreshed?.notes ?? saved.notes,
        tags: Array.isArray(refreshed?.tags)
          ? refreshed.tags
          : Array.isArray(saved.tags)
            ? saved.tags
            : [],
        royaltyRate: refreshed?.royalty_rate ?? null,
        adFundRate: refreshed?.ad_fund_rate ?? null,
        ratePeriods: ratePeriodsByStore.get(storeId) ?? [],
        updatedAt: refreshed?.profile_updated_at ?? saved.updated_at,
      },
    });
  } catch (error) {
    if (error instanceof StoreSiteProfileValidationError) {
      return res.status(400).json({
        error: "bad_request",
        detail: error.message,
      });
    }
    console.error("[store-site-profiles] tag update failed", error);
    return res.status(500).json({
      error: "internal_error",
      detail: "Unable to update store tags.",
    });
  }
}
