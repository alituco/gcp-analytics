import type { PoolClient } from "pg";
import { ACCESS_MANIFEST } from "./manifest";

/** Public, non-secret module settings used by the platform access screen. */
export async function readBrandModules(client: Pick<PoolClient, "query">) {
  const settings = await client.query(
    "SELECT revision FROM public.brand_module_settings WHERE singleton",
  );
  if (settings.rowCount !== 1) throw new Error("Missing brand module settings");
  const revision = Number(settings.rows[0].revision);
  if (!Number.isSafeInteger(revision) || revision < 1)
    throw new Error("Invalid brand module revision");
  const brands = await client.query<{ brand_key: string }>(
    "SELECT brand_key FROM public.brands ORDER BY brand_key",
  );
  const rows = await client.query(
    "SELECT brand_key,module_id,enabled,revision FROM public.brand_module_approvals ORDER BY brand_key,module_id",
  );
  const approvals = brands.rows.flatMap(({ brand_key }) =>
    Object.entries(ACCESS_MANIFEST).flatMap(([module_id, definition]) => {
      if (
        !definition.franchiseeEligible ||
        !(brand_key in definition.readiness) ||
        (definition.readiness as Record<string, string>)[brand_key] !== "ready"
      )
        return [];
      const row = rows.rows.find(
        (a) => a.brand_key === brand_key && a.module_id === module_id,
      );
      return [
        {
          brand_key,
          module_id,
          enabled: row?.enabled === true,
          revision: Number(row?.revision ?? 0),
        },
      ];
    }),
  );
  return { revision, approvals };
}
