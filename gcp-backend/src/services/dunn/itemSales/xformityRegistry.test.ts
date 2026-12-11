import assert from "node:assert/strict";
import test from "node:test";
import {
  findXformityRules,
  getXformityRule,
  xformityMappingStatus,
} from "./xformityRegistry";

test("xFormity searches use exact product codes independently of Plum ID and name", () => {
  assert.deepEqual(
    findXformityRules("2778").map((r) => [r.code, r.name, r.pairs]),
    [["2778", "Croissant", [["4128", "Croissant"]]]],
  );
  assert.equal(findXformityRules("987654321").length, 0);
  assert.deepEqual(
    findXformityRules("", ["xf:2778", "2778", "3047"]).map((r) => r.code),
    ["2778", "3047"],
  );
  assert.ok(
    findXformityRules("Cinnamon Coffee Cake").some((r) => r.code === "3950"),
  );
  assert.equal(getXformityRule("2778")?.mode, "explicit_default_croissant");
});

test("receipt-tested aliases remain scoped to their product", () => {
  const cases: [string, string[]][] = [
    ["2761", ["4173", "5868", "6223"]],
    ["2825", ["4184", "4560"]],
    ["2837", ["4200", "4371"]],
    ["2839", ["4202", "5870"]],
    ["5872", ["5873", "5895"]],
    ["5874", ["5875", "5896"]],
    ["3047", ["3047", "4709"]],
  ];
  for (const [code, wanted] of cases) {
    assert.deepEqual(
      getXformityRule(code)
        ?.pairs.map(([id]) => id)
        .sort(),
      wanted,
      code,
    );
  }
});

test("the registry retains source evidence, unverified candidates and explicitly withheld codes", () => {
  const rules = findXformityRules();
  assert.equal(rules.length, 1373);
  assert.equal(rules.filter((r) => r.mode === "withheld").length, 28);
  for (const r of rules) {
    if (r.mode === "withheld") {
      assert.equal(r.pairs.length, 0);
      assert.ok(r.withheldReason);
      assert.equal(xformityMappingStatus(r), "unmapped");
    } else {
      assert.ok(
        r.allId || r.pairs.length || r.defaults.length || r.portions.length,
        r.code,
      );
    }
  }
  assert.equal(xformityMappingStatus(getXformityRule("2761")!), "candidate");
  const syrup = getXformityRule("2858");
  assert.ok(syrup?.portionButtons.some((b) => b.shot && b.weight === 0.5));
});

test("catering selectors carry their verified parent roles", () => {
  for (const code of ["4569", "4574", "4577"])
    assert.deepEqual(getXformityRule(code)?.parentIds, [
      "3270",
      "4829",
      "4835",
    ]);
  for (const code of ["4622", "4624"])
    assert.deepEqual(getXformityRule(code)?.parentIds, ["4616"]);
  assert.deepEqual(getXformityRule("3950")?.parentIds, []);
});
