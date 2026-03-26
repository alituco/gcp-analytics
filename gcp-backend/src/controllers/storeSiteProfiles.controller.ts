import type { Request, Response } from "express";
import {
  getUserAccessibleStores,
  getUserAccessibleStoresWithSiteProfile,
  upsertStoreSiteProfile,
} from "../repositories/stores.repo";
import {
  requireCapability,
  requireRequestAuthContext,
  resolveScopedStoreIdNums,
} from "../services/auth/authorization.service";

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

  if (!authz.user.franchisee_id) {
    return res.status(403).json({ error: "forbidden" });
  }

  const rows = await getUserAccessibleStoresWithSiteProfile(
    authz.user.franchisee_id,
    brandKey,
  );
  const canEdit = authz.hasCapability("store_profiles.edit");

  return res.json({
    brand: brandKey,
    canEdit,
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
      parkingSpotsCount: r.parking_spots_count,
      parkingSpotsRaw: r.parking_spots_raw,
      hasPatio: r.has_patio,
      seatsInterior: r.seats_interior,
      seatsPatio: r.seats_patio,
      notes: r.notes,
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
    const saved = await upsertStoreSiteProfile({
      storeId,
      updatedByUserId: authz.user.id,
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
    });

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
        address: saved.address,
        areaSqft: saved.area_sqft,
        realEstateType: saved.real_estate_type,
        serviceBarModel: saved.service_bar_model,
        parkingSpotsCount: saved.parking_spots_count,
        parkingSpotsRaw: saved.parking_spots_raw,
        hasPatio: saved.has_patio,
        seatsInterior: saved.seats_interior,
        seatsPatio: saved.seats_patio,
        notes: saved.notes,
        updatedAt: saved.updated_at,
      },
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "failed to update store profile";
    return res.status(400).json({ error: message });
  }
}
