// Deliberately starts only HTTP: no schedulers, email jobs or cache warmers.
import { createApp } from "../app";
import { env } from "../config/env";
import { pool } from "../config/db";

if (env.IS_PRODUCTION || env.APP_ENV !== "staging") {
  throw new Error(
    "Auth preview requires APP_ENV=staging and APP_PRODUCTION=false",
  );
}
const server = createApp().listen(env.PORT, "127.0.0.1", () => {
  console.log(`Auth preview backend: http://127.0.0.1:${env.PORT}`);
});
async function shutdown() {
  server.close();
  await pool.end();
}
process.once("SIGTERM", () => {
  void shutdown();
});
process.once("SIGINT", () => {
  void shutdown();
});
