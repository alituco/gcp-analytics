import assert from "node:assert/strict";
import test from "node:test";
import { unclassifiedTableClipboard } from "./unclassifiedExport";

test("exports real table and TSV with mapping identifiers, zeros, fractional quantity and cents", () => {
  const content = unclassifiedTableClipboard([
    {
      itemId: "123",
      itemName: "Iced <Coffee> & Tea",
      quantity: 1.5,
      netSales: 4.25,
    },
    { itemId: "456", itemName: "Other", quantity: 0, netSales: 0 },
  ]);
  assert.equal(
    content.text,
    "POS item ID\tPOS item\tQuantity\tNet sales\n123\tIced <Coffee> & Tea\t1.5\t4.25\n456\tOther\t0\t0.00",
  );
  assert.ok(content.html.startsWith("<table><thead>"));
  assert.ok(content.html.includes("Iced &lt;Coffee&gt; &amp; Tea"));
  assert.ok(content.html.includes("<td>0.00</td>"));
});

test("normalizes embedded separators and keeps POS names from executing as spreadsheet formulas", () => {
  const content = unclassifiedTableClipboard([
    {
      itemId: "=ID",
      itemName: "@SUM(1,2)\tMenu\nName",
      quantity: -1,
      netSales: -2.5,
    },
  ]);
  assert.equal(content.text.split("\n").length, 2);
  assert.equal(
    content.text.split("\n")[1],
    "'=ID\t'@SUM(1,2) Menu Name\t-1\t-2.50",
  );
});
