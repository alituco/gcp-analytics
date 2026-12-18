import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { TimeHorizonData } from "../types";
import TimeHorizonGrid from "./TimeHorizonGrid";

const row: TimeHorizonData = {
  horizon: "YTD",
  sales: 1070000,
  trafficCount: 46000,
  varianceToLY: -16.31,
};
const coverage = {
  matchedDays: 255,
  eligibleDays: 256,
  excludedDays: 91,
  comparisonStart: "2026-04-06",
  storeCount: 1,
};
const render = (...data: TimeHorizonData[]) =>
  renderToStaticMarkup(<TimeHorizonGrid data={data} />);

test("a partial comparison shows the cutoff, missing dates and unchanged full totals", () => {
  const html = render(
    { ...row, coverage },
    {
      ...row,
      horizon: "QTD",
      varianceToLY: -20.76,
      coverage: {
        ...coverage,
        matchedDays: 73,
        eligibleDays: 74,
        excludedDays: 0,
      },
    },
  );
  assert.match(html, /\$1\.07M/);
  assert.match(html, /46\.0K/);
  assert.match(html, /-16\.3%/);
  assert.match(html, /Since Apr 6 · 255\/256 days · 1 missing/);
  assert.match(html, /-20\.8%/);
  assert.match(html, /73\/74 days · 1 missing/);
  assert.match(html, /Sales and traffic include all reported days/);
  assert.match(html, /matched days at the same store, 52 weeks apart/);
});

test("a mixed group reports store-days without implying a shared start date", () => {
  const html = render({ ...row, coverage: { ...coverage, storeCount: 2 } });
  assert.match(html, /91 excluded · 255\/256 store-days · 1 missing/);
  assert.doesNotMatch(html, /Since/);
});

test("missing comparisons, ineligible days and a zero baseline have distinct explanations", () => {
  const noVariance = { ...row, varianceToLY: null };
  const html = render({
    ...noVariance,
    coverage: { ...coverage, matchedDays: 0 },
  });
  assert.match(html, /N\/A/);
  assert.match(html, /0\/256 days · 256 missing/);
  assert.doesNotMatch(html, /\$0/);
  const ineligible = render({
    ...noVariance,
    coverage: {
      ...coverage,
      matchedDays: 0,
      eligibleDays: 0,
      comparisonStart: null,
    },
  });
  assert.match(ineligible, /No eligible days/);
  assert.doesNotMatch(ineligible, /missing|\$0/);
  const zero = render({
    ...noVariance,
    coverage: { ...coverage, matchedDays: 256, excludedDays: 0 },
  });
  assert.match(zero, /N\/A/);
  assert.match(zero, /Matched sales last year were \$0/);
  assert.doesNotMatch(zero, /missing/);
});

test("complete and legacy results remain compact", () => {
  const html = render(row, {
    ...row,
    horizon: "PTD",
    coverage: { ...coverage, matchedDays: 256, excludedDays: 0 },
  });
  assert.doesNotMatch(html, /Since|missing|days/);
});
