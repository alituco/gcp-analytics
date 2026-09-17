import { loadEnvironment } from "../config/loadEnvironment";
loadEnvironment();
async function check() {
  const { pool } = await import("../config/db");
  try {
    const result = await pool.query(
      "SELECT heartbeat_at>now()-interval '180 seconds' AS online FROM public.ezcater_portal_worker WHERE id=true",
    );
    if (!result.rows[0]?.online) process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
void check().catch(() => {
  process.exitCode = 1;
});
