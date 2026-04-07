import "dotenv/config";

import { pool } from "../config/db";

async function main() {
  console.log("[cogs:migrate-pair-key] start");

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const duplicates = await client.query<{
      brand_key: string;
      source_system: string;
      store_id: number | null;
      item_id: string;
      button_name_norm: string;
      row_count: number;
    }>(
      `
        SELECT
          brand_key,
          source_system,
          store_id,
          item_id,
          button_name_norm,
          COUNT(*)::int AS row_count
        FROM public.cogs_pos_item_map
        WHERE item_id IS NOT NULL
        GROUP BY brand_key, source_system, store_id, item_id, button_name_norm
        HAVING COUNT(*) > 1
        LIMIT 25
      `,
    );
    if (duplicates.rows.length > 0) {
      throw new Error(
        `duplicate item+button mapping rows detected; resolve first: ${JSON.stringify(duplicates.rows)}`,
      );
    }

    await client.query(
      `
        DROP INDEX IF EXISTS public.cogs_pos_item_map_uq_item_global;
        DROP INDEX IF EXISTS public.cogs_pos_item_map_uq_item_store;
      `,
    );

    await client.query(
      `
        CREATE UNIQUE INDEX IF NOT EXISTS cogs_pos_item_map_uq_item_button_global
          ON public.cogs_pos_item_map (brand_key, source_system, item_id, button_name_norm)
          WHERE item_id IS NOT NULL AND store_id IS NULL;
      `,
    );
    await client.query(
      `
        CREATE UNIQUE INDEX IF NOT EXISTS cogs_pos_item_map_uq_item_button_store
          ON public.cogs_pos_item_map (brand_key, source_system, store_id, item_id, button_name_norm)
          WHERE item_id IS NOT NULL AND store_id IS NOT NULL;
      `,
    );
    await client.query(
      `
        CREATE INDEX IF NOT EXISTS cogs_pos_item_map_item_button_lookup_idx
          ON public.cogs_pos_item_map (brand_key, source_system, item_id, button_name_norm)
          WHERE item_id IS NOT NULL;
      `,
    );

    await client.query("COMMIT");
    console.log("[cogs:migrate-pair-key] done");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
    await pool.end().catch(() => undefined);
  }
}

main().catch((error) => {
  console.error("[cogs:migrate-pair-key] failed", error);
  process.exit(1);
});
