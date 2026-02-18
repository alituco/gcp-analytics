import { Router } from "express";
import { login, me, logout, getBrands } from "../controllers/auth.controller";
import { requireAuth } from "../middleware/requireAuth";

export const authRoutes = Router();

authRoutes.post("/auth/login", login);
authRoutes.get("/auth/me", requireAuth, me);
authRoutes.get("/auth/brands", requireAuth, getBrands);
authRoutes.post("/auth/logout", logout);
