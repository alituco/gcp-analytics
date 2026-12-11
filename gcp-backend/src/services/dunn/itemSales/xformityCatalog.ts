import { loadXformityRegistry } from "./publishedXformityRules";
import { pool } from "../../../config/db";
import { ItemCatalogUnavailableError } from "../../itemCatalog/errors";
import { ItemSalesInputError, validateStores } from "./validation";
import {
  findXformityRules,
  type XformityRule,
  xformityMappingStatus,
} from "./xformityRegistry";

const limit = 200;
type ObservationSelector = { code: string; id: string; name: string | null };

type CatalogPublication = {
  ready: boolean;
  available_through: string | null;
  observations: {
    code: string;
    first_seen: string;
    last_seen: string;
    store_count: number;
  }[];
};

function observationSelectors(rule: XformityRule): ObservationSelector[] {
  if (rule.allId) return [{ code: rule.code, id: rule.allId, name: null }];
  if (rule.mode === "withheld") return [];
  const pairs =
    rule.mode === "portion"
      ? rule.portionButtons.map((b) => [b.id, b.name])
      : rule.pairs;
  return pairs.map(([id, name]) => ({ code: rule.code, id, name }));
}

/** Names/codes describe the chain's mapping; dates/counts describe only observed
 * source buttons in the caller's authorized stores (defaults are receipt-derived). */
export async function searchXformityCatalog(input: {
  storeIds: number[];
  search?: string;
  ids?: string[];
}) {
  const stores = validateStores(input.storeIds);
  if (
    input.search !== undefined &&
    (typeof input.search !== "string" || input.search.length > 100)
  )
    throw new ItemSalesInputError("Search must be at most 100 characters.");
  if (
    input.ids !== undefined &&
    (!Array.isArray(input.ids) ||
      input.ids.length > 250 ||
      input.ids.some(
        (id) => typeof id !== "string" || !/^(?:xf:)?[0-9]{1,60}$/.test(id),
      ))
  ) {
    throw new ItemSalesInputError("Paste up to 250 numeric xFormity codes.");
  }

  const term = input.search?.trim();
  const codes = input.ids?.length
    ? input.ids
    : term && /^(?:xf:)?[0-9]+$/i.test(term)
      ? [term.toLowerCase()]
      : undefined;
  const registry = await loadXformityRegistry(codes);
  const matches = findXformityRules(input.search, input.ids, registry);
  const rules = matches.slice(0, limit);
  const selectors = rules.flatMap(observationSelectors);
  let publication: CatalogPublication | undefined;
  try {
    ({
      rows: [publication],
    } = await pool.query<CatalogPublication>(
      `WITH authorized_stores AS (
         SELECT id FROM public.stores WHERE brand_key='dunn_brothers'
           AND ltrim(store_key,'0')=ANY($1::text[])
       ), selectors AS (
         SELECT * FROM jsonb_to_recordset($2::jsonb) AS t(code text,id text,name text)
       ), observed AS (
         SELECT x.code, MIN(c.first_seen)::text AS first_seen,
           MAX(c.last_seen)::text AS last_seen, COUNT(DISTINCT c.store_id)::integer AS store_count
         FROM selectors x JOIN serving.item_catalog c ON c.pos_item_id=x.id
           AND (x.name IS NULL OR c.exact_name=x.name)
         JOIN authorized_stores s ON s.id=c.store_id
         WHERE c.brand_key='dunn_brothers' AND c.observed_days>0
         GROUP BY x.code
       )
       SELECT last_success_at IS NOT NULL AND window_start IS NOT NULL AND window_end IS NOT NULL AS ready,
         CASE WHEN EXISTS (
           SELECT 1 FROM serving.item_catalog c JOIN authorized_stores s ON s.id=c.store_id
           WHERE c.brand_key='dunn_brothers' AND c.observed_days>0
         ) THEN window_end::text END AS available_through,
         COALESCE((SELECT jsonb_agg(o) FROM observed o),'[]'::jsonb) AS observations
       FROM serving.item_catalog_sync_state WHERE brand_key='dunn_brothers'`,
      [stores.map(String), JSON.stringify(selectors)],
    ));
  } catch (error) {
    if (["42P01", "3F000"].includes(String((error as { code?: string })?.code)))
      throw new ItemCatalogUnavailableError();
    throw error;
  }
  if (!publication?.ready) throw new ItemCatalogUnavailableError();
  const observed = new Map(publication.observations.map((o) => [o.code, o]));
  return {
    items: rules.map((rule) => {
      const row = observed.get(rule.code);
      return {
        itemId: `xf:${rule.code}`,
        itemName: rule.name,
        xFormityCode: rule.code,
        buttonNames: rule.mode === "withheld" ? [] : [rule.name],
        mappingStatus: xformityMappingStatus(rule),
        mappingEvidence: rule.withheldReason || rule.evidence,
        firstSeen: row?.first_seen ?? "",
        lastSeen: row?.last_seen ?? "",
        storeCount: row?.store_count ?? 0,
      };
    }),
    availableThrough: publication.available_through,
    truncated: matches.length > limit,
  };
}
