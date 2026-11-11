import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";

import { routes } from "./routes";
import { notFound } from "./middleware/notFound";
import { authErrorHandler, errorHandler } from "./middleware/errorHandler";
import { getAuthMode, getCognitoConfig } from "./services/auth/cognito";
import { env } from "./config/env";

export function createApp() {
  const authMode = getAuthMode();
  const cognito = authMode !== "legacy" ? getCognitoConfig() : null;
  if (
    (authMode === "hybrid" || (authMode === "legacy" && env.IS_PRODUCTION)) &&
    (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32)
  ) {
    throw new Error(
      "Legacy authentication requires an explicit JWT_SECRET of at least 32 characters in hybrid/production mode",
    );
  }
  if (
    env.IS_PRODUCTION &&
    cognito &&
    !cognito.publicOrigin.startsWith("https://")
  ) {
    throw new Error(
      "Production authentication requires an HTTPS public origin",
    );
  }
  const app = express();

  app.use(
    cors({
      origin: process.env.CORS_ORIGIN?.split(",") ?? ["http://localhost:3000"],
      credentials: true,
    }),
  );

  app.use(cookieParser());
  app.use(express.json());

  app.use("/api", routes);

  app.use(notFound);
  app.use(authErrorHandler);
  app.use(errorHandler);

  return app;
}
