import {
  getUserRecipeCatalogBrands,
  isRecipePlatformAdmin,
} from "../repositories/recipeCatalogAccess.repo";
import type { Request, Response } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env";
import {
  findUserByEmail,
  getFranchiseeNameById,
} from "../repositories/users.repo";
import { verifyPassword } from "../services/auth/passwords";
import { requireRequestAuthContext } from "../services/auth/authorization.service";

type AuthedRequest = Request & {
  auth?: {
    userId: number;
    email?: string;
    role?: string;
  };
};

function toTitleCaseWord(value: string): string {
  if (!value) return value;
  return value.charAt(0).toUpperCase() + value.slice(1).toLowerCase();
}

function emailLocalToDisplayName(email: string): string | null {
  const local = String(email ?? "").split("@")[0] ?? "";
  const cleaned = local.replace(/[^a-zA-Z0-9._-]/g, "");
  if (!cleaned) return null;

  const parts = cleaned
    .split(/[._-]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;

  return parts.map(toTitleCaseWord).join(" ");
}

function buildUserDisplayName(user: {
  email: string;
  first_name?: string | null;
  last_name?: string | null;
  full_name?: string | null;
  name?: string | null;
}): string | null {
  const fullName = String(user.full_name ?? "").trim();
  if (fullName) return fullName;

  const legacyName = String(user.name ?? "").trim();
  if (legacyName) return legacyName;

  const firstName = String(user.first_name ?? "").trim();
  const lastName = String(user.last_name ?? "").trim();
  const fromParts = [firstName, lastName].filter(Boolean).join(" ").trim();
  if (fromParts) return fromParts;

  return emailLocalToDisplayName(user.email);
}

function cookieOpts() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: env.COOKIE_SECURE,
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

  const organization = user.franchisee_id
    ? await getFranchiseeNameById(user.franchisee_id)
    : null;
  const displayName = buildUserDisplayName(user);

  const token = jwt.sign(
    { sub: user.id, email: user.email, role: user.role },
    env.JWT_SECRET,
    { expiresIn: "7d" },
  );

  res.cookie(env.COOKIE_NAME, token, cookieOpts());

  return res.json({
    ok: true,
    user: {
      id: user.id,
      email: user.email,
      role: user.role,
      franchisee_id: user.franchisee_id,
      organization,
      display_name: displayName,
    },
  });
}

async function getGrantedCatalogAccess(userId: number) {
  const [grants, platformAdmin] = await Promise.all([
    getUserRecipeCatalogBrands(userId),
    isRecipePlatformAdmin(userId),
  ]);
  const brands = grants.filter((brand) => brand !== "mooyah");
  if (platformAdmin) brands.push("mooyah");
  return { brands, platformAdmin };
}

export async function me(req: Request, res: Response) {
  // requireAuth already verified token, but we can return a fresh user record
  const userId = (req as AuthedRequest).auth?.userId;
  if (!userId) return res.status(401).json({ error: "unauthorized" });

  const authz = await requireRequestAuthContext(req, res);
  if (!authz) return;
  const { user } = authz;
  const { brands: catalogBrands, platformAdmin } =
    authz.accessProfile === "standard"
      ? await getGrantedCatalogAccess(user.id)
      : { brands: [], platformAdmin: false };
  const capabilities = new Set<string>(authz.capabilities);
  if (catalogBrands.length) capabilities.add("analytics.read");
  if (platformAdmin) {
    capabilities.add("mooyah.recipes.manage");
    capabilities.add("itrade.import");
  }
  const organization = user.franchisee_id
    ? await getFranchiseeNameById(user.franchisee_id)
    : null;
  const displayName = buildUserDisplayName(user);

  return res.json({
    user: {
      id: user.id,
      email: user.email,
      role: user.role,
      franchisee_id: user.franchisee_id,
      organization,
      display_name: displayName,
      accessibleBrands: [
        ...new Set([...authz.accessibleBrands, ...catalogBrands]),
      ],
      recipeCatalogBrands: catalogBrands,
      capabilities: [...capabilities],
      accessProfile: authz.accessProfile,
    },
  });
}

export async function logout(_req: Request, res: Response) {
  // Match cookie options so clear works reliably across environments
  const { httpOnly, sameSite, secure } = cookieOpts();
  res.clearCookie(env.COOKIE_NAME, { httpOnly, sameSite, secure });
  return res.json({ ok: true });
}

export async function getBrands(req: Request, res: Response) {
  const userId = (req as AuthedRequest).auth?.userId;
  if (!userId) return res.status(401).json({ error: "unauthorized" });

  const authz = await requireRequestAuthContext(req, res);
  if (!authz) return;
  const brands =
    authz.accessProfile === "dbac_reporting"
      ? authz.accessibleBrands.filter((brand) => brand === "dunn_brothers")
      : [
          ...new Set([
            ...authz.accessibleBrands,
            ...(await getGrantedCatalogAccess(authz.user.id)).brands,
          ]),
        ];

  return res.json({ brands });
}
