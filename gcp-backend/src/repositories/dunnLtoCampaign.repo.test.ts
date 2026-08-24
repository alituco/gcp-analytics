import assert from "node:assert/strict";
import test from "node:test";

import {
  dunnLtoCampaignRepositoryTestUtils,
  type DunnLtoCampaignItemInput,
} from "./dunnLtoCampaign.repo";

function item(
  overrides: Partial<DunnLtoCampaignItemInput> = {},
): DunnLtoCampaignItemInput {
  return {
    itemId: "00123",
    externalId: "CMI00123",
    workbookItemName: "Workbook item",
    variation: "M",
    outputItemName: "M Export item",
    inclusionStatus: "included",
    displayOrder: 1,
    aliases: [
      {
        sourceItemId: "00123",
        buttonName: " Exact POS name ",
        status: "approved",
      },
    ],
    ...overrides,
  };
}

function draft(items: DunnLtoCampaignItemInput[] = [item()]) {
  return {
    label: "Summer 2026",
    description: "Approved exact mappings",
    minDate: "2026-06-01",
    effectiveEndDate: null,
    filenamePrefix: "Dunn_Brothers_summer_2026_LTO",
    items,
  };
}

test("normalization preserves numeric text IDs and exact button-name whitespace", () => {
  const normalized = dunnLtoCampaignRepositoryTestUtils.normalizeDraft(draft());
  assert.equal(normalized.items[0].itemId, "00123");
  assert.equal(normalized.items[0].aliases[0].sourceItemId, "00123");
  assert.equal(normalized.items[0].aliases[0].buttonName, " Exact POS name ");
});

test("normalization rejects nonnumeric IDs and spreadsheet-formula output names", () => {
  assert.throws(
    () =>
      dunnLtoCampaignRepositoryTestUtils.normalizeDraft(
        draft([item({ itemId: "123 OR 1=1" })]),
      ),
    /must contain 1 to 32 digits/,
  );
  assert.throws(
    () =>
      dunnLtoCampaignRepositoryTestUtils.normalizeDraft(
        draft([item({ outputItemName: "=1+1" })]),
      ),
    /spreadsheet formula prefix/,
  );
});

test("normalization enforces independent approved aliases and mapping limits", () => {
  assert.throws(
    () =>
      dunnLtoCampaignRepositoryTestUtils.normalizeDraft(
        draft([item({ inclusionStatus: "pending" })]),
      ),
    /pending item .* cannot have an approved alias/,
  );
  assert.throws(
    () =>
      dunnLtoCampaignRepositoryTestUtils.normalizeDraft(
        draft([
          item({
            aliases: Array.from({ length: 21 }, (_, index) => ({
              sourceItemId: "00123",
              buttonName: `Alias${index}`,
              status: "approved" as const,
            })),
          }),
        ]),
      ),
    /more than 20 aliases/,
  );
});

test("content hashes are canonical across input item order", () => {
  const first = item({ itemId: "1", displayOrder: 1 });
  const second = item({
    itemId: "2",
    externalId: "CMI2",
    displayOrder: 2,
    aliases: [{ sourceItemId: "2", buttonName: "Button2", status: "approved" }],
  });
  const normalized = dunnLtoCampaignRepositoryTestUtils.normalizeDraft(
    draft([second, first]),
  );
  const reordered = dunnLtoCampaignRepositoryTestUtils.normalizeDraft(
    draft([first, second]),
  );
  assert.equal(
    dunnLtoCampaignRepositoryTestUtils.contentHash(normalized),
    dunnLtoCampaignRepositoryTestUtils.contentHash(reordered),
  );
});
