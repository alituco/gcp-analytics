import test from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { readInvoiceDates } from "../../scripts/import_shopify_invoice_dates";
import { parseFilters } from "./filters";

function workbook() {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("Orders");
  sheet.addRow([
    "Shopify PO #",
    "Finalised Invoice Date",
    "Date to Invoice / Ship",
    "Order Date (Date Entered)",
  ]);
  sheet.addRow([
    123,
    new Date("2025-08-21"),
    new Date("2025-08-20"),
    new Date("2025-07-21"),
  ]);
  sheet.addRow([124, null, new Date("2025-08-22"), new Date("2025-07-22")]);
  sheet.addRow([125, null, null, new Date("2025-07-23")]);
  return book;
}

test("invoice importer uses finalized, planned, then entered dates and records the actual evidence", () => {
  assert.deepEqual(readInvoiceDates(workbook()), [
    { number: "123", row: 2, date: "2025-08-21", basis: "invoice" },
    { number: "124", row: 3, date: "2025-08-22", basis: "planned" },
    { number: "125", row: 4, date: "2025-07-23", basis: "entered" },
  ]);
  const duplicate = workbook();
  duplicate.getWorksheet("Orders")!.addRow([123, new Date("2025-09-01")]);
  assert.throws(() => readInvoiceDates(duplicate), /unique/);
  const malformed = workbook();
  malformed.getWorksheet("Orders")!.getCell("B2").value = "not a date";
  assert.throws(() => readInvoiceDates(malformed), /Invalid invoice date/);
});

test("date basis is validated and old API clients retain sales-date behavior", () => {
  const query = { start: "2026-08-01", end: "2026-08-31" };
  assert.equal(parseFilters(query).dateBasis, undefined);
  assert.equal(
    parseFilters({ ...query, dateBasis: "invoice" }).dateBasis,
    "invoice",
  );
  assert.throws(
    () => parseFilters({ ...query, dateBasis: "anything" }),
    /invoice or sales dates/,
  );
});
