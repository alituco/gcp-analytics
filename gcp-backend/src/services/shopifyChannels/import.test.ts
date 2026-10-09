import test from "node:test";
import assert from "node:assert/strict";
import { createRequire, Module } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
test("workbook seeding preserves inherited defaults, holds mixed buyers, and rejects malformed/duplicate references", async (t) => {
  const req = createRequire(__filename),
    dbId = req.resolve("../../config/db"),
    old = req.cache[dbId];
  const calls: { sql: string; params: unknown[] }[] = [];
  const client = {
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      if (sql.includes("FROM shopify_identity.order_contacts"))
        return {
          rows: [
            {
              number: "100",
              entity_id: "gid://shopify/Order/1",
              customer_id: "gid://shopify/Customer/1",
            },
            {
              number: "101",
              entity_id: "gid://shopify/Order/2",
              customer_id: "gid://shopify/Customer/1",
            },
          ],
        };
      if (sql.includes("RETURNING revision"))
        return { rows: [{ revision: 1 }] };
      return { rows: [] };
    },
    release: () => {},
  };
  req.cache[dbId] = Object.assign(new Module(dbId), {
    exports: { pool: { connect: async () => client } },
    loaded: true,
  });
  const oldEnv = process.env.APP_ENV;
  process.env.APP_ENV = "staging";
  const dir = await mkdtemp(path.join(tmpdir(), "shopify-seed-test-"));
  t.after(async () => {
    if (old) req.cache[dbId] = old;
    else delete req.cache[dbId];
    if (oldEnv === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = oldEnv;
    await rm(dir, { recursive: true, force: true });
  });
  const { importMappings } = req(
    "../../scripts/import_shopify_channel_mappings",
  );
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet("Orders");
  sheet.getCell("D1").value = "Order";
  for (const [n, number, channel] of [
    [2, "100", "CPG"],
    [3, "101", " Wholesale "],
  ] as const) {
    sheet.getCell(`D${n}`).value = number;
    sheet.getCell(`L${n}`).value = "Business";
    sheet.getCell(`M${n}`).value = channel;
  }
  sheet.getCell("L4").value = { formula: 'IF(D4="","",D4)' };
  const file = path.join(dir, "input.xlsx");
  await wb.xlsx.writeFile(file);
  const result = await importMappings(file, true);
  assert.equal(result.mixedChannelCustomers, 1);
  const account = calls.find((c) =>
    c.sql.startsWith("INSERT INTO app_shopify_channels.accounts"),
  )!;
  assert.equal(account.params[4], true);
  const binding = calls.find((c) =>
    c.sql.startsWith("INSERT INTO app_shopify_channels.customer_links"),
  )!;
  assert.equal(binding.params[3], null);
  assert.equal(binding.params[4], true);
  assert(
    !calls.some((c) =>
      c.sql.includes("INSERT INTO app_shopify_channels.order_overrides"),
    ),
  );
  sheet.getCell("M3").value = "Unknown";
  await wb.xlsx.writeFile(file);
  await assert.rejects(
    importMappings(file),
    /Invalid account mapping at Orders row 3/,
  );
  sheet.getCell("M3").value = "CPG";
  sheet.getCell("D3").value = "100";
  await wb.xlsx.writeFile(file);
  await assert.rejects(importMappings(file), /Duplicate reference order/);
});
