import type { Request, Response } from "express";
import jwt from "jsonwebtoken";
import {
  findUserByEmail,
  findUserById,
  getUserAccessibleBrands,
} from "../repositories/users.repo";
import { verifyPassword } from "../services/auth/passwords";

const COOKIE_NAME = process.env.COOKIE_NAME || "gcp_auth";
const JWT_SECRET = process.env.JWT_SECRET || "dev_secret_change_me";

type AuthedRequest = Request & {
  auth?: {
    userId: number;
    email?: string;
    role?: string;
  };
};

function cookieOpts() {
  const prod = process.env.NODE_ENV === "production";
  const sameSite: "lax" | "none" = prod ? "none" : "lax";
  return {
    httpOnly: true,
    // When frontend and backend are on different origins in prod, cookies need SameSite=None + Secure.
    sameSite,
    secure: prod,
    maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
  };
}

export async function login(req: Request, res: Response) {
  const email = String(req.body?.email || "")
    .trim()
    .toLowerCase();
  const password = String(req.body?.password || "");

  if (!email || !password) {
    return res.status(400).json({ error: "email and password required" });
  }

  const user = await findUserByEmail(email);
  if (!user || !user.is_active) {
    return res.status(401).json({ error: "invalid credentials" });
  }

  const ok = await verifyPassword(password, user.password_hash);
  if (!ok) {
    return res.status(401).json({ error: "invalid credentials" });
  }

  const token = jwt.sign(
    { sub: user.id, email: user.email, role: user.role },
    JWT_SECRET,
    { expiresIn: "7d" },
  );

  res.cookie(COOKIE_NAME, token, cookieOpts());

  return res.json({
    ok: true,
    user: {
      id: user.id,
      email: user.email,
      role: user.role,
      franchisee_id: user.franchisee_id,
    },
  });
}

export async function me(req: Request, res: Response) {
  // requireAuth already verified token, but we can return a fresh user record
  const userId = (req as AuthedRequest).auth?.userId;
  if (!userId) return res.status(401).json({ error: "unauthorized" });

  const user = await findUserById(userId);
  if (!user) return res.status(404).json({ error: "user not found" });

  return res.json({
    user: {
      id: user.id,
      email: user.email,
      role: user.role,
      franchisee_id: user.franchisee_id,
    },
  });
}

export async function logout(_req: Request, res: Response) {
  // Match cookie options so clear works reliably across environments
  const { httpOnly, sameSite, secure } = cookieOpts();
  res.clearCookie(COOKIE_NAME, { httpOnly, sameSite, secure });
  return res.json({ ok: true });
}

export async function getBrands(req: Request, res: Response) {
  const userId = (req as AuthedRequest).auth?.userId;
  if (!userId) return res.status(401).json({ error: "unauthorized" });

  const brands = await getUserAccessibleBrands(userId);

  return res.json({ brands });
}
