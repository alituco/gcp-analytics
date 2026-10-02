import assert from "node:assert/strict";
import test from "node:test";
import { csvText } from "./exports";

test("CSV preserves captured amounts, delimiters, quotes and unavailable values", () => {
  assert.equal(
    csvText([
      ["Order", "Net"],
      ['Item, "quoted"', 12.5],
      [null, 0],
    ]),
    '"Order","Net"\r\n"Item, ""quoted""","12.5"\r\n"","0"',
  );
});

test("CSV neutralizes formulas in captured strings without changing numeric values", () => {
  assert.equal(
    csvText([["=1+1", " +SUM(A1)", "-10", "@name", -10]]),
    '"\'=1+1","\' +SUM(A1)","\'-10","\'@name","-10"',
  );
});
