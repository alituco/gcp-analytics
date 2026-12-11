import { pool } from "../../../config/db";
import { getReviewObservation } from "./mappingIngestion";
import { pairKey, ruleSelectors, type Candidate } from "./mappingCandidates";
import { reviewDayEvidence } from "./mappingReceipts";
import { findXformityRules } from "./xformityRegistry";
import { ItemSalesInputError } from "./validation";

const pageSize = 50;
const bundled = ruleSelectors(findXformityRules());
const reservedIds = [...bundled.wholeIds];
const reservedPairs = JSON.stringify(bundled.pairs);

async function searchReviewChoices(suggestions: Candidate[], term: string) {
  // An empty search is just the report's suggestions. A typed search includes
  // observed historical buttons even when they had no sales on this report day.
  const pattern = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const { rows } = await pool.query<Candidate>(
    `
    WITH suggestions AS (
      SELECT * FROM jsonb_to_recordset($1::jsonb) s("itemId" text,"buttonName" text)
    ), possible AS (
      SELECT "itemId","buttonName",true AS suggested FROM suggestions
      WHERE $2='' OR lower("itemId") LIKE $3 OR lower("buttonName") LIKE $3
      UNION ALL
      SELECT c.pos_item_id,c.exact_name,false FROM serving.item_catalog c
      WHERE $2<>'' AND c.brand_key='dunn_brothers' AND c.observed_days>0
        AND (lower(c.pos_item_id COLLATE "default") LIKE $3 OR lower(c.exact_name COLLATE "default") LIKE $3)
    ), reserved AS (
      SELECT * FROM jsonb_to_recordset($5::jsonb) p("itemId" text,"buttonName" text)
    )
    SELECT p."itemId",p."buttonName" FROM possible p
    WHERE NOT(p."itemId"=ANY($4::text[]))
      AND p."buttonName" !~ '[[:cntrl:]]'
      AND NOT EXISTS (SELECT 1 FROM reserved r WHERE (r."itemId",r."buttonName")=(p."itemId",p."buttonName"))
      AND NOT EXISTS (SELECT 1 FROM serving.dunn_xformity_item_mapping_pairs m WHERE
        (m.plum_item_id,m.plum_button_name)=(p."itemId",p."buttonName"))
    GROUP BY p."itemId",p."buttonName"
    ORDER BY (p."itemId"=$2) DESC, bool_or(p.suggested) DESC, (lower(p."buttonName")=$2) DESC,
      lower(p."buttonName"),p."buttonName",p."itemId"
    LIMIT $6`,
    [
      JSON.stringify(suggestions),
      term,
      pattern,
      reservedIds,
      reservedPairs,
      pageSize + 1,
    ],
  );
  return rows;
}

export async function getMappingReviewEvidence(
  runId: number,
  code: string,
  query: string,
) {
  if (typeof query !== "string" || query.length > 300)
    throw new ItemSalesInputError("Search must be at most 300 characters.");
  const observation = await getReviewObservation(runId, code);
  if (!observation) return null;
  const choices = await searchReviewChoices(
    observation.candidates,
    query.trim().toLowerCase(),
  );
  const day = choices.length
    ? await reviewDayEvidence(observation.businessDate)
    : null;
  return {
    businessDate: observation.businessDate,
    quantity: observation.quantity,
    netSalesCents: observation.netSalesCents,
    candidates: choices.slice(0, pageSize).map((c) => {
      const actual = day?.evidence.get(pairKey(c));
      return {
        ...c,
        quantity: actual ? actual.quantity : day?.complete ? 0 : null,
        netSalesCents: actual ? actual.netSalesCents : day?.complete ? 0 : null,
      };
    }),
    hasMore: choices.length > pageSize,
  };
}
