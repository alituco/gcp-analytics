import { Router } from "express";
import { hello } from "../controllers/dunn.controller";

export const dunnRoutes = Router();

dunnRoutes.get("/api/dunn/hello", hello);
