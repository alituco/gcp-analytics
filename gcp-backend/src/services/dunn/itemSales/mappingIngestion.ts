import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { pool } from "../../../config/db";
import { receiptButtons, receiptEvidence } from "./mappingReceipts";
import {
  pairKey,
  proposeMappings,
  selectorOwners,
  totalsConfirm,
  validateReport,
  type Candidate,
  type PMixProduct,
  type PublishedPair,
} from "./mappingCandidates";
import { findXformityRules } from "./xformityRegistry";
import { containsControlCharacters, ITEM_SALES_MAX_ITEMS } from "./validation";
export type { PMixProduct } from "./mappingCandidates";

export class MappingReviewError extends Error {}
export type MappingItem = {
  code: string;
  name: string;
  status: "mapped" | "review" | "waiting";
  candidates: Candidate[];
};
export type MappingRun = {
  runId: number;
  businessDate: string;
  status: "running" | "complete" | "failed";
  error: string | null;
  mappedCount: number;
  reviewCount: number;
  waitingCount: number;
  items: MappingItem[];
};

export async function startMappingRun(runId: number): Promise<string | null> {
  const claim = randomUUID();
  const result = await pool.query(
    `
    WITH abandoned AS (
      UPDATE serving.dunn_item_mapping_runs m SET status='failed', error='Mapping check was interrupted.'
      WHERE m.run_id<>$1 AND m.status='running'
        AND m.started_at < now()-interval '2 hours'
    ) INSERT INTO serving.dunn_item_mapping_runs AS m(run_id,status,claim)
    SELECT id,'running',$2::uuid FROM public.plum_ingestion_runs WHERE id=$1 AND brand_key='dunn_brothers'
    ON CONFLICT (run_id) DO UPDATE SET status='running', claim=EXCLUDED.claim, started_at=now(),error=NULL
      WHERE m.status='failed' OR (m.status='running' AND m.started_at < now()-interval '2 hours')
    RETURNING run_id`,
    [runId, claim],
  );
  return result.rowCount ? claim : null;
}

export async function failMappingRun(
  runId: number,
  error: string,
  claim: string,
) {
  await pool.query(
    `UPDATE serving.dunn_item_mapping_runs SET status='failed',error=$3
    WHERE run_id=$1 AND claim=$2 AND status='running'`,
    [runId, claim, error.slice(0, 1000)],
  );
}

const rules = findXformityRules();
const publishedSql =
  "SELECT code,plum_item_id,plum_button_name FROM serving.dunn_xformity_item_mapping_pairs";
type PreparedObservation = {
  product: PMixProduct;
  candidates: Candidate[];
  sharedName: boolean;
  retry: boolean;
  conflictingTotals: boolean;
  confirmed?: Candidate;
};

const receiptSource = { receiptButtons, receiptEvidence };

async function prepare(
  date: string,
  report: PMixProduct[],
  sharedPreviously: Set<string>,
  published: PublishedPair[],
  receipts: typeof receiptSource,
): Promise<PreparedObservation[]> {
  const knownCodes = new Set([...rules, ...published].map((r) => r.code));
  if (report.every((p) => knownCodes.has(p.code))) return [];
  const through = new Date().toISOString().slice(0, 10);
  const { buttons, sites } = await receipts.receiptButtons(date, through);
  const proposals = proposeMappings(
    report,
    buttons,
    selectorOwners(rules, published),
    knownCodes,
  );
  const eligible = proposals.flatMap((p) =>
    p.verify && !sharedPreviously.has(p.product.code) ? [p.verify] : [],
  );
  const evidence = await receipts.receiptEvidence(
    date,
    through,
    eligible,
    sites,
  );
  return proposals.map((p) => {
    const sharedName = sharedPreviously.has(p.product.code) || p.sharedName;
    const totals =
      p.verify && !sharedName ? evidence.get(pairKey(p.verify)) : undefined;
    return {
      product: p.product,
      candidates: p.candidates,
      sharedName,
      conflictingTotals: Boolean(totals && !totalsConfirm(p.product, totals)),
      confirmed: totalsConfirm(p.product, totals) ? p.verify : undefined,
      retry:
        !p.candidates.length || Boolean(p.verify && !sharedName && !totals),
    };
  });
}

async function publication<T>(work: (client: PoolClient) => Promise<T>) {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    // The expensive receipt reads happen before this short publication lock.
    await c.query(
      "SELECT pg_advisory_xact_lock(hashtext('serving.dunn_xformity_item_mappings'))",
    );
    const result = await work(c);
    await c.query("COMMIT");
    return result;
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}

async function recordObservations(
  client: PoolClient,
  runId: number,
  prepared: PreparedObservation[],
) {
  for (const p of prepared) {
    const { code, name, quantity, netSales } = p.product;
    await client.query(
      `INSERT INTO serving.dunn_item_mapping_observations
        (run_id,code,name,quantity,net_cents,candidates,shared_name,retry_needed,conflicting_totals)
      VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9)
      ON CONFLICT (run_id,code) DO UPDATE SET candidates=EXCLUDED.candidates,
        checked_at=now(),retry_needed=EXCLUDED.retry_needed, conflicting_totals=EXCLUDED.conflicting_totals`,
      [
        runId,
        code,
        name,
        quantity,
        Math.round(netSales * 100),
        JSON.stringify(p.candidates),
        p.sharedName,
        p.retry,
        p.conflictingTotals,
      ],
    );
  }
}

// Consider competing identities seen on other business days (including
// concurrently completed runs) before publishing a permanent selection.
async function publishConfirmed(
  client: PoolClient,
  runId: number,
  prepared: PreparedObservation[],
) {
  for (const { product, confirmed } of prepared) {
    if (!confirmed) continue;
    await client.query(
      `WITH new_mapping AS (
         INSERT INTO serving.dunn_xformity_item_mappings (code,name,source_run_id)
         SELECT $1,$2,$5 WHERE NOT EXISTS (
           SELECT 1 FROM serving.dunn_xformity_item_mapping_pairs
           WHERE plum_item_id=$3 AND plum_button_name=$4
         ) AND NOT EXISTS (
           SELECT 1 FROM serving.dunn_item_mapping_observations o
           WHERE (o.code=$1 AND (o.shared_name OR o.conflicting_totals OR EXISTS (
             SELECT 1 FROM jsonb_array_elements(o.candidates) c WHERE c<>$6::jsonb)))
             OR (o.code<>$1 AND o.candidates @> jsonb_build_array($6::jsonb))
         ) ON CONFLICT (code) DO NOTHING RETURNING code
       )
       INSERT INTO serving.dunn_xformity_item_mapping_pairs (code,plum_item_id,plum_button_name)
       SELECT code,$3,$4 FROM new_mapping`,
      [
        product.code,
        product.name,
        confirmed.itemId,
        confirmed.buttonName,
        runId,
        JSON.stringify(confirmed),
      ],
    );
  }
}

type PendingDay = {
  run_id: string;
  business_date: string;
  code: string;
  name: string;
  quantity: string;
  net_cents: string;
  shared_name: boolean;
};

async function requireClaim(
  c: PoolClient,
  runId: number,
  date: string,
  claim: string,
) {
  const valid = await c.query(
    `SELECT 1 FROM serving.dunn_item_mapping_runs m
      JOIN public.plum_ingestion_runs r ON r.id=m.run_id
      WHERE m.run_id=$1 AND m.claim=$2 AND m.status='running' AND r.target_busi_date=$3::date FOR UPDATE OF m`,
    [runId, claim, date],
  );
  if (!valid.rowCount)
    throw new Error("The mapping run date or claim no longer matches.");
}

export async function finishMappingRun(
  runId: number,
  date: string,
  rows: PMixProduct[],
  claim: string,
  receipts = receiptSource,
) {
  validateReport(rows);
  const published = (await pool.query<PublishedPair>(publishedSql)).rows;
  const unknown = proposeMappings(
    rows,
    [],
    () => false,
    new Set([...rules, ...published].map((p) => p.code)),
  );
  // The BI report may outlive this process or arrive before Athena can serve the date.
  // Keep its exact daily facts so a later run can reconcile a one-off sale.
  await publication(async (c) => {
    await requireClaim(c, runId, date, claim);
    await c.query(
      "DELETE FROM serving.dunn_item_mapping_observations WHERE run_id=$1",
      [runId],
    );
    await recordObservations(
      c,
      runId,
      unknown.map((p) => ({ ...p, retry: true, conflictingTotals: false })),
    );
  });
  const current = await prepare(date, rows, new Set(), published, receipts);
  // Revisit an earlier PMix day even when a one-off item never sells again.
  // Rotate through pending days, including cases where the partial receipt day
  // yielded a candidate but lacked complete chain coverage for automatic approval.
  const old = await pool.query<PendingDay>(
    `WITH pending AS (
      SELECT o.*,s.target_busi_date::text AS business_date
      FROM serving.dunn_item_mapping_observations o
      JOIN public.plum_ingestion_runs s ON s.id=o.run_id
      JOIN serving.dunn_item_mapping_runs r USING(run_id)
      LEFT JOIN serving.dunn_xformity_item_mappings m USING(code)
      WHERE r.status<>'running' AND m.code IS NULL AND o.retry_needed AND o.run_id<>$1
    ), next_run AS (
      SELECT run_id FROM pending GROUP BY run_id ORDER BY min(checked_at),run_id LIMIT 1
    ) SELECT run_id,business_date,code,name,quantity,net_cents,shared_name
      FROM pending JOIN next_run USING(run_id)`,
    [runId],
  );
  const previous = old.rows;
  let replay: PreparedObservation[] = [];
  let replayError: string | null = null;
  if (previous.length) {
    try {
      replay = await prepare(
        previous[0].business_date,
        previous.map((r) => ({
          code: r.code,
          name: r.name,
          quantity: Number(r.quantity),
          netSales: Number(r.net_cents) / 100,
        })),
        new Set(previous.filter((r) => r.shared_name).map((r) => r.code)),
        published,
        receipts,
      );
    } catch {
      replayError = "The receipt recheck failed. A later ingestion will retry.";
    }
  }
  await publication(async (c) => {
    await requireClaim(c, runId, date, claim);
    await recordObservations(c, runId, current);
    const previousId = Number(previous[0]?.run_id);
    const prior =
      previous.length &&
      (
        await c.query(
          "SELECT 1 FROM serving.dunn_item_mapping_runs WHERE run_id=$1 AND status<>'running' FOR UPDATE",
          [previousId],
        )
      ).rowCount;
    if (prior) {
      if (replayError) {
        await c.query(
          "UPDATE serving.dunn_item_mapping_observations SET checked_at=now() WHERE run_id=$1 AND retry_needed",
          [previousId],
        );
        await c.query(
          "UPDATE serving.dunn_item_mapping_runs SET error=$2 WHERE run_id=$1",
          [previousId, replayError],
        );
      } else {
        await recordObservations(c, previousId, replay);
        await c.query(
          "UPDATE serving.dunn_item_mapping_runs SET error=NULL,status='complete' WHERE run_id=$1",
          [previousId],
        );
      }
    }
    await publishConfirmed(c, runId, current);
    if (prior) await publishConfirmed(c, previousId, replay);
    await c.query(
      "UPDATE serving.dunn_item_mapping_runs SET status='complete' WHERE run_id=$1",
      [runId],
    );
  });
}

// An empty newer receipt day must not hide an older actionable observation.
// Exclude pairs since claimed by another published product from both reading and approval.
const availableChoices = `SELECT coalesce(jsonb_agg(choice ORDER BY ordinal),'[]'::jsonb) AS choices
  FROM jsonb_array_elements(o.candidates) WITH ORDINALITY AS a(choice,ordinal)
  WHERE NOT EXISTS (SELECT 1 FROM serving.dunn_xformity_item_mapping_pairs other
    WHERE other.code<>o.code AND other.plum_item_id=choice->>'itemId' AND other.plum_button_name=choice->>'buttonName')`;

const latestOpen = `
  SELECT DISTINCT ON (o.code) o.code,o.run_id,o.name,o.quantity,o.net_cents,
    av.choices AS candidates,s.target_busi_date::text AS business_date,r.status
  FROM serving.dunn_item_mapping_observations o
  JOIN serving.dunn_item_mapping_runs r USING(run_id)
  JOIN public.plum_ingestion_runs s ON s.id=o.run_id
  LEFT JOIN serving.dunn_xformity_item_mappings p USING(code)
  CROSS JOIN LATERAL (${availableChoices}) av
  WHERE p.code IS NULL
  ORDER BY o.code,(r.status='complete') DESC,(jsonb_array_length(av.choices)>0) DESC,
    s.target_busi_date DESC,o.run_id DESC`;

export async function getReviewObservation(
  runId: number,
  code: string,
  db: Pick<PoolClient, "query"> = pool,
) {
  const result = await db.query<{
    name: string;
    business_date: string;
    quantity: string;
    net_cents: string;
    candidates: Candidate[];
  }>(
    `SELECT name,business_date,quantity,net_cents,candidates FROM (${latestOpen}) current
     WHERE run_id=$1 AND code=$2 AND status='complete'`,
    [runId, code],
  );
  const row = result.rows[0];
  return row
    ? {
        name: row.name,
        businessDate: row.business_date,
        quantity: Number(row.quantity),
        netSalesCents: Number(row.net_cents),
        candidates: row.candidates,
      }
    : null;
}

export async function approveMapping(
  runId: number,
  code: string,
  candidates: Candidate[],
  reviewer: string,
) {
  if (
    !Array.isArray(candidates) ||
    !candidates.length ||
    candidates.length > ITEM_SALES_MAX_ITEMS
  ) {
    throw new MappingReviewError(
      `Choose between 1 and ${ITEM_SALES_MAX_ITEMS} Plum items.`,
    );
  }
  for (const c of candidates) {
    if (
      !c ||
      typeof c.itemId !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(c.itemId) ||
      typeof c.buttonName !== "string" ||
      !c.buttonName.trim() ||
      c.buttonName.length > 300 ||
      containsControlCharacters(c.buttonName)
    ) {
      throw new MappingReviewError(
        "Choose valid Plum item IDs and receipt names.",
      );
    }
  }
  const selection = new Map(candidates.map((p) => [pairKey(p), p]));
  const selectedPairs = [...selection.values()];
  await publication(async (c) => {
    const row = await getReviewObservation(runId, code, c);
    if (!row) {
      // Only replay an identical committed selection from this same review.
      const existing = (
        await c.query<Candidate>(
          `SELECT plum_item_id AS "itemId",plum_button_name AS "buttonName"
        FROM serving.dunn_xformity_item_mappings JOIN serving.dunn_xformity_item_mapping_pairs USING(code)
        WHERE source_run_id=$1 AND code=$2`,
          [runId, code],
        )
      ).rows;
      if (
        existing.length === selection.size &&
        existing.every((p) => selection.has(pairKey(p)))
      )
        return;
      throw new MappingReviewError(
        "This review has changed or the code has already been mapped. Refresh the table.",
      );
    }
    const published = (await c.query<PublishedPair>(publishedSql)).rows;
    const owned = selectorOwners(rules, published);
    if (rules.some((r) => r.code === code) || selectedPairs.some(owned)) {
      throw new MappingReviewError(
        "A selected item already belongs to a mapping. Refresh the table.",
      );
    }
    const suggestionKeys = new Set(row.candidates.map(pairKey));
    const searched = selectedPairs.filter(
      (p) => !suggestionKeys.has(pairKey(p)),
    );
    if (searched.length) {
      const unknown = await c.query(
        `SELECT 1 FROM unnest($1::text[], $2::text[]) AS p(id,name)
         WHERE NOT EXISTS (
           SELECT 1 FROM serving.item_catalog i WHERE i.brand_key='dunn_brothers'
             AND i.observed_days>0 AND i.pos_item_id=p.id AND i.exact_name=p.name
         ) LIMIT 1`,
        [searched.map((p) => p.itemId), searched.map((p) => p.buttonName)],
      );
      if (unknown.rowCount)
        throw new MappingReviewError(
          "Choose a suggested item or an observed Dunn item from search.",
        );
    }
    await c.query(
      `INSERT INTO serving.dunn_xformity_item_mappings (code,name,source_run_id,approved_by)
       VALUES ($1,$2,$3,$4)`,
      [code, row.name, runId, reviewer],
    );
    await c.query(
      `INSERT INTO serving.dunn_xformity_item_mapping_pairs (code,plum_item_id,plum_button_name)
       SELECT $1,p.id,p.name FROM unnest($2::text[], $3::text[]) AS p(id,name)`,
      [
        code,
        selectedPairs.map((p) => p.itemId),
        selectedPairs.map((p) => p.buttonName),
      ],
    );
  });
}

export async function listMappingRuns(
  limit = 30,
  runIds?: number[],
): Promise<MappingRun[]> {
  type Result = {
    run_id: string;
    business_date: string;
    status: MappingRun["status"];
    error: string | null;
    items: MappingItem[];
  };
  const result = await pool.query<Result>(
    `WITH latest_open AS (${latestOpen}), recent AS (
      SELECT run_id FROM serving.dunn_item_mapping_runs
      WHERE ($2::bigint[] IS NULL OR run_id=ANY($2)) ORDER BY run_id DESC LIMIT $1
    ), visible AS (
      SELECT run_id FROM recent UNION SELECT run_id FROM latest_open
    )
    SELECT r.run_id,s.target_busi_date::text AS business_date,r.status,r.error,coalesce((
      SELECT jsonb_agg(jsonb_build_object('code',o.code,'name',o.name,'candidates',av.choices,
        'status', CASE WHEN p.code IS NOT NULL THEN 'mapped'
                       WHEN jsonb_array_length(av.choices)>0 THEN 'review' ELSE 'waiting' END)
        ORDER BY o.name,o.code)
      FROM serving.dunn_item_mapping_observations o
      LEFT JOIN serving.dunn_xformity_item_mappings p USING(code)
      CROSS JOIN LATERAL (${availableChoices}) av
      WHERE o.run_id=r.run_id AND (p.source_run_id=r.run_id OR EXISTS (
         SELECT 1 FROM latest_open l WHERE (l.code,l.run_id)=(o.code,o.run_id)))
    ),'[]'::jsonb) AS items
    FROM serving.dunn_item_mapping_runs r JOIN visible v USING(run_id)
    JOIN public.plum_ingestion_runs s ON s.id=r.run_id ORDER BY r.run_id DESC`,
    [Math.min(Math.max(limit, 1), 1000), runIds ?? null],
  );
  return result.rows.map((r) => ({
    runId: Number(r.run_id),
    businessDate: r.business_date,
    status: r.status,
    error: r.error,
    items: r.items,
    mappedCount: r.items.filter((i) => i.status === "mapped").length,
    reviewCount: r.items.filter((i) => i.status === "review").length,
    waitingCount: r.items.filter((i) => i.status === "waiting").length,
  }));
}
