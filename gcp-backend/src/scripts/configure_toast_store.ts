// Opt-in setup for a new Toast-only Rusty location. Directory ownership,
// report delivery, and credentials are managed independently.
import { readFileSync } from "node:fs";
import { pool } from "../config/db";
import { resolveByStoreKey } from "../data/rustyLocations";

async function configure(path: string, apply: boolean) {
  const config = JSON.parse(readFileSync(path, "utf8"));
  const {
    storeKey,
    firstSale,
    restaurantGuid,
    managementSetGuid,
    restaurantSetGuid,
    reportGroupId,
    reportLocationToken,
    timezone,
  } = config;
  const store =
    typeof storeKey === "string" && /^\d+$/.test(storeKey)
      ? resolveByStoreKey(storeKey)
      : null;
  const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
  if (
    storeKey !== "3973" ||
    !store?.toastOpeningDate ||
    store.displayName !== config.displayName ||
    firstSale !== store.toastOpeningDate ||
    timezone !== "America/New_York" ||
    ![restaurantGuid, managementSetGuid, restaurantSetGuid].every(
      (v) => typeof v === "string" && uuid.test(v),
    ) ||
    typeof reportGroupId !== "string" ||
    !/^\d+$/.test(reportGroupId) ||
    typeof reportLocationToken !== "string" ||
    !reportLocationToken.trim()
  )
    throw new Error("Invalid or unverified Toast configuration");
  const db = await pool.connect();
  try {
    await db.query(apply ? "BEGIN" : "BEGIN READ ONLY");
    const directory = await db.query(
      `SELECT id,store_key,display_name FROM public.stores
      WHERE brand_key='rusty_taco' AND ltrim(store_key,'0')=$1 ${apply ? "FOR UPDATE" : ""}`,
      [storeKey],
    );
    const row = directory.rows[0];
    if (
      directory.rowCount !== 1 ||
      row.store_key !== storeKey ||
      row.display_name !== store.displayName
    )
      throw new Error(
        "Register and verify exactly one matching store in the directory first",
      );
    const id = row.id;
    const existing = await db.query(
      `SELECT
      EXISTS(SELECT FROM public.toast_store_configs WHERE store_id=$1 OR restaurant_guid=$2::uuid OR report_location_token=$3)
      OR EXISTS(SELECT FROM public.pos_store_source_periods WHERE store_id=$1)
      OR EXISTS(SELECT FROM public.store_metric_source_periods WHERE store_id=$1 AND metric_type='labor')
      OR EXISTS(SELECT FROM public.plum_daily_store_sales WHERE store_id=$1)
      AS conflict`,
      [id, restaurantGuid, reportLocationToken],
    );
    if (existing.rows[0].conflict)
      throw new Error(
        "Existing location, routing or sales would conflict with setup",
      );
    if (apply) {
      await db.query(
        `INSERT INTO public.toast_store_configs
        (brand_key,store_id,restaurant_guid,management_set_guid,restaurant_set_guid,report_group_id,report_location_token,timezone,enabled)
        VALUES ('rusty_taco',$1,$2,$3,$4,$5,$6,$7,true)`,
        [
          id,
          restaurantGuid,
          managementSetGuid,
          restaurantSetGuid,
          reportGroupId,
          reportLocationToken,
          timezone,
        ],
      );
      await db.query(
        `INSERT INTO public.pos_store_source_periods
       (brand_key,store_id,source_system,effective_start_date,enabled)
       VALUES ('rusty_taco',$1,'toast_pos',$2::date,true)`,
        [id, firstSale],
      );
      await db.query(
        `INSERT INTO public.store_metric_source_periods
       (brand_key,store_id,metric_type,availability_state,effective_start_date,reason_code,reason)
       VALUES ('rusty_taco',$1,'labor','not_connected',$2::date,'sales_only_toast','Toast Sales Summary provides no labor data.')`,
        [id, firstSale],
      );
    }
    await db.query("COMMIT");
    console.log(
      "Routing only. Scheduling also requires an active store and inclusion in the Rusty daily report. This command does not change either setting.",
    );
    console.log(
      apply ? "Configured" : "Preview only",
      store.displayName,
      storeKey,
      firstSale,
    );
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}

const [path, flag, ...extra] = process.argv.slice(2);
if (!path || extra.length || (flag !== undefined && flag !== "--apply"))
  throw new Error("Expected reporting.json and optional --apply");
void configure(path, flag === "--apply")
  .catch((error: unknown) => {
    // Do not expose SQL parameters or private file fragments in logs.
    if (
      error instanceof Error &&
      /^(Invalid or unverified|Register and verify|Existing location)/.test(
        error.message,
      )
    )
      console.error(error.message);
    else
      console.error(
        "Unable to configure Toast. Check the private file and database connection.",
      );
    process.exitCode = 1;
  })
  .finally(() => pool.end());
