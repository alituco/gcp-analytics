import type { Request, Response } from "express";
import { findUserById } from "../repositories/users.repo";
import { getUserAccessibleStores } from "../repositories/stores.repo";
import { getAccessExecution } from "../services/accessV2/runtime";
import {
  getRustyPlumSettings,
  resolveEffectiveRustyPlumStoreIds,
} from "../services/rusty/rustyPlumSettings.service";

type AuthedRequest = Request & {
  auth?: {
    userId: number;
    email?: string;
    role?: string;
  };
};

function parseBrandKeys(q: unknown): string[] {
  if (!q) return [];
  const raw = Array.isArray(q) ? q.join(",") : String(q);
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseBooleanFlag(raw: unknown): boolean {
  const value = String(Array.isArray(raw) ? raw[0] : (raw ?? ""))
    .trim()
    .toLowerCase();
  return value === "1" || value === "true" || value === "yes";
}

function normalizeStoreIdNum(storeKey: string): number | null {
  const raw = String(storeKey ?? "").trim();
  if (!/^\d+$/.test(raw)) return null;
  const normalized = raw.replace(/^0+/, "") || "0";
  const parsed = Number.parseInt(normalized, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

/**
 * GET /api/stores?brand=<brandKey>[&brand=<brandKey2>] or /api/stores?brand=key1,key2
 * Optional query: rustyPlumChecklistOnly=true filters Rusty stores to the Plum report checklist.
 * Returns stores accessible to the user for the specified brand(s).
 */
export async function getStores(req: Request, res: Response) {
  const userId = (req as AuthedRequest).auth?.userId;
  if (!userId) return res.status(401).json({ error: "unauthorized" });

  const brandKeys = parseBrandKeys(req.query.brand);
  if (brandKeys.length === 0) {
    return res.status(400).json({ error: "brand query parameter required" });
  }

  const user = await findUserById(userId);
  const scoped = getAccessExecution();
  if (!user || (!scoped && !user.franchisee_id)) {
    return res.status(403).json({ error: "user has no franchisee access" });
  }

  const storesNested = await Promise.all(
    brandKeys.map((brandKey) =>
      getUserAccessibleStores(
        user.franchisee_id ?? 0,
        brandKey,
        Boolean(scoped),
      ),
    ),
  );

  let stores = storesNested.flat();
  if (
    brandKeys.includes("rusty_taco") &&
    parseBooleanFlag(req.query.rustyPlumChecklistOnly)
  ) {
    const settings = await getRustyPlumSettings();
    const availableRustyStoreIds = stores
      .filter((store) => store.brand_key === "rusty_taco")
      .map((store) => normalizeStoreIdNum(store.store_key))
      .filter((storeId): storeId is number => storeId !== null);
    const checklistStoreIdSet = new Set(
      resolveEffectiveRustyPlumStoreIds({
        availableStoreIds: availableRustyStoreIds,
        storeMode: settings.storeMode,
        selectedStoreIds: settings.selectedStoreIds,
      }),
    );

    stores = stores.filter((store) => {
      if (store.brand_key !== "rusty_taco") return true;
      const storeIdNum = normalizeStoreIdNum(store.store_key);
      return storeIdNum !== null && checklistStoreIdSet.has(storeIdNum);
    });
  }

  return res.json({ stores });
}
