import assert from "node:assert/strict";
import test from "node:test";

import type { PoolClient } from "pg";

import { upsertStoreSiteProfileTags } from "./stores.repo";

test("tag-only profile upsert preserves every non-tag profile field", async () => {
  let capturedSql = "";
  let capturedValues: unknown[] = [];
  const returnedRow = {
    store_id: 11,
    address: "123 Existing Ave",
    area_sqft: 1800,
    real_estate_type: "End Cap",
    service_bar_model: "Counter Service",
    has_drive_through: true,
    parking_spots_count: 20,
    parking_spots_raw: "20",
    has_patio: true,
    seats_interior: 30,
    seats_patio: 12,
    notes: "Existing profile data",
    tags: ["Corporate"],
    updated_at: "2026-09-04T12:00:00.000Z",
  };
  const db = {
    query: async (sql: string, values?: unknown[]) => {
      capturedSql = sql;
      capturedValues = values ?? [];
      return { rows: [returnedRow] };
    },
  } as unknown as Pick<PoolClient, "query">;

  const result = await upsertStoreSiteProfileTags(
    {
      storeId: 11,
      updatedByUserId: 42,
      tags: ["Corporate"],
    },
    db,
  );

  assert.deepEqual(result, returnedRow);
  assert.deepEqual(capturedValues, [11, ["Corporate"], 42]);
  assert.match(
    capturedSql,
    /INSERT INTO public\.store_site_profile\s*\(\s*store_id,\s*tags,\s*updated_by_user_id,\s*updated_at\s*\)/i,
  );

  const conflictClause = capturedSql.slice(capturedSql.indexOf("ON CONFLICT"));
  assert.match(conflictClause, /DO UPDATE SET\s+tags = EXCLUDED\.tags/i);
  assert.match(
    conflictClause,
    /updated_by_user_id = EXCLUDED\.updated_by_user_id/i,
  );
  assert.doesNotMatch(conflictClause, /address\s*=/i);
  assert.doesNotMatch(conflictClause, /area_sqft\s*=/i);
  assert.doesNotMatch(conflictClause, /has_drive_through\s*=/i);
  assert.doesNotMatch(conflictClause, /royalty/i);
  assert.doesNotMatch(conflictClause, /ad_fund/i);
});
