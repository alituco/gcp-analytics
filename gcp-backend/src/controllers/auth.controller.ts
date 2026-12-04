import { isPlatformAdmin } from "../repositories/platformAdmin.repo";
import type { RequestAuthContext } from "../services/auth/authorization.service";
import { hasPlatformAccess } from "../services/accessV2/policy";
import type { Request, Response } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env";
import {
  findUserByEmail,
  getFranchiseeNameById,
} from "../repositories/users.repo";
import { verifyPassword } from "../services/auth/passwords";
import { requireRequestAuthContext } from "../services/auth/authorization.service";
import type { ActingRequest } from "../services/auth/impersonation";
import { canCreateNativePassword } from "../services/accessV2/enrollment.service";
import {
  authCookieOptions,
  legacyCredentialsAllowed,
} from "../services/auth/authHttp";
import {
  getAuthMode,
  isOpaqueSession,
  revokeSession,
} from "../services/auth/cognito";

type AuthedRequest = Request & {
  auth?: {
    userId: number;
    email?: string;
    role?: string;
  };
  authSession?: { provider: "cognito" | "google"; googleLinked: boolean };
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
    ...authCookieOptions(),
    maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
  };
}

async function passwordLogin(req: Request, res: Response) {
  if (getAuthMode() === "cognito")
    return res.status(403).json({
      error: "Please use the new sign-in method",
      code: "COGNITO_REQUIRED",
    });
  const email = String(req.body?.email || "")
    .trim()
    .toLowerCase();
  const password = String(req.body?.password || "");

  if (!email || !password) {
    return res.status(400).json({ error: "email and password required" });
  }

  let user;
  try {
    user = await findUserByEmail(email);
  } catch {
    return res.status(503).json({ error: "Sign-in temporarily unavailable" });
  }
  if (
    !user ||
    !user.is_active ||
    !user.password_hash ||
    !legacyCredentialsAllowed(user)
  ) {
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

async function canUseMooyahPilot(auth: RequestAuthContext) {
  return (
    auth.accessProfile === "standard" &&
    (!auth.accessV2 || hasPlatformAccess(auth.accessV2.context)) &&
    (await isPlatformAdmin(auth.user.id))
  );
}

async function currentUser(req: Request, res: Response) {
  const acting = req as ActingRequest;
  // requireAuth already verified token, but we can return a fresh user record
  const userId = (req as AuthedRequest).auth?.userId;
  if (!userId) return res.status(401).json({ error: "unauthorized" });

  const authz = await requireRequestAuthContext(req, res);
  if (!authz) return;
  const { user } = authz;
  const pilot = await canUseMooyahPilot(authz);
  const organization = authz.accessView
    ? (authz.accessView.contexts.find(
        (context) => context.key === authz.accessView?.selectedContext,
      )?.label ?? null)
    : user.franchisee_id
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
      accessibleBrands: pilot
        ? [...new Set([...authz.accessibleBrands, "mooyah"])]
        : authz.accessibleBrands,
      recipeCatalogBrands: pilot ? ["mooyah"] : [],
      capabilities: pilot
        ? [...authz.capabilities, "mooyah.recipes.manage", "itrade.import"]
        : authz.capabilities,
      accessProfile: authz.accessProfile,
      authProvider: acting.impersonation
        ? "impersonation"
        : ((req as AuthedRequest).authSession?.provider ?? "legacy"),
      googleLinked: acting.impersonation
        ? false
        : ((req as AuthedRequest).authSession?.googleLinked ?? false),
      canSwitchAccounts: acting.canSwitchAccounts === true,
      ...(acting.impersonation ? { impersonation: acting.impersonation } : {}),
      canCreatePassword:
        !acting.impersonation &&
        (await canCreateNativePassword(
          user.id,
          (req as AuthedRequest).authSession?.provider,
        )),
      ...(authz.accessView ? { access: authz.accessView } : {}),
    },
  });
}

export async function logout(req: Request, res: Response) {
  const token = req.cookies?.[env.COOKIE_NAME];
  let logoutUrl: string | undefined;
  if (token && isOpaqueSession(token) && getAuthMode() !== "legacy") {
    try {
      ({ logoutUrl } = await revokeSession(token));
    } catch {
      return res
        .status(503)
        .json({ error: "Sign-out temporarily unavailable. Please retry." });
    }
  }
  // Match cookie options so clear works reliably across environments
  res.clearCookie(env.COOKIE_NAME, authCookieOptions());
  return res.json({ ok: true, ...(logoutUrl ? { logoutUrl } : {}) });
}

export async function getBrands(req: Request, res: Response) {
  const userId = (req as AuthedRequest).auth?.userId;
  if (!userId) return res.status(401).json({ error: "unauthorized" });

  const authz = await requireRequestAuthContext(req, res);
  if (!authz) return;
  const brands =
    authz.accessProfile === "dbac_reporting"
      ? authz.accessibleBrands.filter((brand) => brand === "dunn_brothers")
      : authz.accessibleBrands;

  return res.json({
    brands: (await canUseMooyahPilot(authz))
      ? [...new Set([...brands, "mooyah"])]
      : brands,
  });
}

export async function login(req: Request, res: Response) {
  try {
    return await passwordLogin(req, res);
  } catch {
    return res.status(503).json({
      error: "Sign-in temporarily unavailable",
      code: "TEMPORARILY_UNAVAILABLE",
    });
  }
}

export async function me(req: Request, res: Response) {
  try {
    return await currentUser(req, res);
  } catch {
    return res.status(503).json({
      error: "Authentication temporarily unavailable",
      code: "TEMPORARILY_UNAVAILABLE",
    });
  }
}
