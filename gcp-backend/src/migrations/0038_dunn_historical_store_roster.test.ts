import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const migration = readFileSync(
  join(__dirname, "0038_dunn_historical_store_roster.sql"),
  "utf8",
);

test("historical Dunn roster seeds every missing numbered QU store inactive", () => {
  for (const store of [
    ["2", "Hennepin Ave"],
    ["65", "Addison"],
    ["71", "Rochester North"],
    ["92", "Rochester South"],
    ["177", "Friendswood"],
    ["225", "Devils Lake"],
    ["241", "Waukee"],
  ]) {
    assert.match(migration, new RegExp(`\\('${store[0]}', '${store[1]}'\\)`));
  }

  assert.match(migration, /'dunn_brothers'/);
  assert.match(migration, /false,\s*false/);
  assert.doesNotMatch(migration, /Headquarters Lab|Huntsville Lab/);
});

test("historical Dunn roster grants only the three brand-wide account groups", () => {
  assert.match(migration, /'gcp'/);
  assert.match(migration, /'GCP Multi-Brand Viewer - jgregory'/);
  assert.match(migration, /'GCP Dunn Viewers'/);
  assert.match(migration, /'208'/);
  assert.match(migration, /'248'/);
  assert.match(migration, /ON CONFLICT \(franchisee_id, store_id\) DO NOTHING/);
});
