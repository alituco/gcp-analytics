import { Router } from "express";
import { login, me, logout } from "../controllers/auth.controller";
import { requireAuth } from "../middleware/requireAuth";

export const authRoutes = Router();

authRoutes.post("/auth/login", login);
authRoutes.get("/auth/me", requireAuth, me);
authRoutes.post("/auth/logout", logout);
