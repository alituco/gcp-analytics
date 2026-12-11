import assert from "node:assert/strict";
import test from "node:test";
import { mooyahRecipeStores } from "./mooyahRecipeStores";

test("recipe store options use enabled Daily Sales locations and retain purchasing IDs", () => {
  const roster = [
    {
      storeIdNum: 356,
      storeKey: "356",
      displayName: "Rockwall TX",
      included: true,
      comp: false,
    },
    {
      storeIdNum: 204,
      storeKey: "204",
      displayName: "Fort Worth (Alliance)",
      included: true,
      comp: true,
    },
    {
      storeIdNum: 363,
      storeKey: "363",
      displayName: "Mooyah Pineville",
      included: true,
      comp: false,
    },
    {
      storeIdNum: 351,
      storeKey: "351",
      displayName: "Frisco - Hollyhock",
      included: false,
      comp: true,
    },
  ];
  assert.deepEqual(
    mooyahRecipeStores(
      roster,
      ["113:MOOYAH.113", "204:MOOYAH.204", "351:MOOYAH 351", "356:MOOYAH 356"],
      "351:MOOYAH 351",
    ),
    [
      { locationId: "204:MOOYAH.204", name: "Fort Worth (Alliance) (204)" },
      { locationId: "363", name: "Mooyah Pineville (363)" },
      { locationId: "356:MOOYAH 356", name: "Rockwall TX (356)" },
    ],
  );
});
