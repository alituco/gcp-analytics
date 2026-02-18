import type { Request, Response } from "express";
import { findUserById } from "../repositories/users.repo";
import { getUserAccessibleStores } from "../repositories/stores.repo";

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

/**
 * GET /api/stores?brand=<brandKey>[&brand=<brandKey2>] or /api/stores?brand=key1,key2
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
  if (!user || !user.franchisee_id) {
    return res.status(403).json({ error: "user has no franchisee access" });
  }

  const storesNested = await Promise.all(
    brandKeys.map((brandKey) =>
      getUserAccessibleStores(user.franchisee_id as number, brandKey),
    ),
  );

  const stores = storesNested.flat();
  return res.json({ stores });
}
