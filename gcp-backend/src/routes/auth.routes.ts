import { Router } from "express";
import { login, me, logout, getBrands } from "../controllers/auth.controller";
import { requireAuth } from "../middleware/requireAuth";
import {
  authConfiguration,
  cognitoCallback,
  cognitoLogin,
  googleLink,
} from "../controllers/cognito.controller";
import {
  authenticatedRateKey,
  createAuthRateLimit,
  loginAccountRateKey,
  privateAuthResponse,
  requireAuthOrigin,
} from "../services/auth/authHttp";

export const authRoutes = Router();

authRoutes.use("/auth", privateAuthResponse);
authRoutes.get("/auth/config", authConfiguration);
authRoutes.post(
  "/auth/login",
  requireAuthOrigin,
  createAuthRateLimit(),
  createAuthRateLimit(10, 15 * 60 * 1000, loginAccountRateKey),
  login,
);
authRoutes.get("/auth/cognito/login", createAuthRateLimit(), cognitoLogin);
authRoutes.get(
  "/auth/cognito/callback",
  createAuthRateLimit(),
  cognitoCallback,
);
authRoutes.post(
  "/auth/google/link",
  requireAuthOrigin,
  requireAuth,
  createAuthRateLimit(10, 5 * 60 * 1000, authenticatedRateKey),
  googleLink,
);
authRoutes.get("/auth/me", requireAuth, me);
authRoutes.get("/auth/brands", requireAuth, getBrands);
authRoutes.post("/auth/logout", requireAuthOrigin, logout);
