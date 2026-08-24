import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import type { PoolClient, QueryConfig } from "pg";

import { pool } from "../config/db";
import { createDunnLtoCampaignDraft } from "./dunnLtoCampaign.repo";

function queryText(query: string | QueryConfig): string {
  return (typeof query === "string" ? query : query.text)
    .replace(/\s+/g, " ")
    .trim();
}

test("clone content failure rolls back campaign, revision, items, and aliases together", async (t: TestContext) => {
  const statements: string[] = [];
  let releases = 0;
  const client = {
    async query(query: string | QueryConfig) {
      const sql = queryText(query);
      statements.push(sql);
      if (sql === "BEGIN" || sql === "ROLLBACK") return { rows: [] };
      if (sql.startsWith("INSERT INTO public.dunn_lto_campaigns")) {
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith("SELECT id, archived_at")) {
        return { rows: [{ id: 70, archived_at: null }] };
      }
      if (sql.startsWith("SELECT id FROM public.dunn_lto_campaign_revisions")) {
        return { rows: [] };
      }
      if (sql.startsWith("SELECT COALESCE(MAX(revision_no)")) {
        return { rows: [{ revision_no: 1 }] };
      }
      if (sql.startsWith("INSERT INTO public.dunn_lto_campaign_revisions")) {
        return { rows: [{ id: 314 }], rowCount: 1 };
      }
      if (sql.startsWith("INSERT INTO public.dunn_lto_campaign_items")) {
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith("INSERT INTO public.dunn_lto_campaign_aliases")) {
        throw new Error("simulated alias insert failure");
      }
      throw new Error(`unexpected query: ${sql}`);
    },
    release() {
      releases += 1;
    },
  } as unknown as PoolClient;
  t.mock.method(pool, "connect", async () => client);

  await assert.rejects(
    createDunnLtoCampaignDraft({
      brandKey: "dunn_brothers",
      campaignKey: "winter_2026",
      label: "Winter 2026",
      description: "Atomic clone",
      minDate: "2026-11-01",
      effectiveEndDate: "2027-01-31",
      filenamePrefix: "Dunn_Brothers_winter_2026_LTO_Daily_Frequency",
      createdByUserId: 42,
      items: [
        {
          itemId: "1001",
          externalId: "WORKBOOK-1001",
          workbookItemName: "Workbook drink",
          variation: "M",
          outputItemName: "M Winter Drink",
          inclusionStatus: "included",
          displayOrder: 1,
          aliases: [
            {
              sourceItemId: "9009",
              buttonName: " Exact POS Button ",
              status: "approved",
            },
          ],
        },
      ],
    }),
    /simulated alias insert failure/,
  );

  assert.ok(
    statements.some((sql) =>
      sql.startsWith("INSERT INTO public.dunn_lto_campaign_items"),
    ),
  );
  assert.ok(
    statements.some((sql) =>
      sql.startsWith("INSERT INTO public.dunn_lto_campaign_aliases"),
    ),
  );
  assert.equal(statements.at(-1), "ROLLBACK");
  assert.equal(statements.includes("COMMIT"), false);
  assert.equal(releases, 1);
});
