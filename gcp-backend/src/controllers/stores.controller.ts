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

/**
 * GET /api/stores?brand=<brandKey>
 * Returns stores accessible to the user for the specified brand.
 */
export async function getStores(req: Request, res: Response) {
  const userId = (req as AuthedRequest).auth?.userId;
  if (!userId) return res.status(401).json({ error: "unauthorized" });

  const brandKey = req.query.brand as string;
  if (!brandKey) {
    return res.status(400).json({ error: "brand query parameter required" });
  }

  const user = await findUserById(userId);
  if (!user || !user.franchisee_id) {
    return res.status(403).json({ error: "user has no franchisee access" });
  }

  const stores = await getUserAccessibleStores(user.franchisee_id, brandKey);

  return res.json({ stores });
}
