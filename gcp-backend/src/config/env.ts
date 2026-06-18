import "dotenv/config";

export const env = {
  PORT: parseInt(process.env.PORT ?? "4000", 10),
  NODE_ENV: process.env.NODE_ENV ?? "development",
  COOKIE_NAME: process.env.COOKIE_NAME || "gcp_auth",
  COOKIE_SECURE: process.env.COOKIE_SECURE === "true",
  JWT_SECRET: process.env.JWT_SECRET || "dev_secret_change_me",
};
