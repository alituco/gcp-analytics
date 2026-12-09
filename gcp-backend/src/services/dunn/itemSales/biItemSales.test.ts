import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { Pool } from "pg";
import { pool } from "../../../config/db";
import {
  buildBiItemSalesCsv,
  getBiItemSalesAvailability,
  saveBiStoreDay,
  searchBiItemSalesCatalog,
  validateBiItems,
} from "./biItemSales";

const initial = {
  storeId: 23,
  businessDate: "2026-03-13",
  fetchedAt: "2026-03-14T09:00:00.000Z",
  items: [
    { code: "998877", name: "TNS Biscuit", quantity: "2", netSales: "4.7955" },
  ],
};
const selection = {
  itemId: "xf:998877",
  itemName: "Item 998877",
  buttonNames: [],
};

test("BI selections accept native placeholders and disallow ambiguous legacy IDs", () => {
  assert.deepEqual(validateBiItems([selection]), [selection]);
  assert.throws(
    () => validateBiItems([{ ...selection, itemId: "998877" }]),
    /xFormity product codes/,
  );
  assert.throws(
    () => validateBiItems([selection, selection]),
    /more than once/,
  );
});

const skip =
  process.getuid?.() === 0 ||
  ["initdb", "pg_ctl"].some(
    (exe) => spawnSync(exe, ["--version"], { stdio: "ignore" }).status !== 0,
  );
test(
  "BI snapshot replacement, scoped search and exact CSV metrics",
  {
    skip: skip ? "Requires local PostgreSQL tools and a non-root user" : false,
  },
  async (t) => {
    const dir = mkdtempSync("/tmp/bi-item-test-");
    const data = path.join(dir, "data");
    const db = new Pool({
      host: dir,
      port: 54681,
      user: "bi_test",
      database: "postgres",
    });
    const ctl = (...args: string[]) =>
      execFileSync("pg_ctl", ["-D", data, ...args], { stdio: "pipe" });
    let started = false;
    try {
      execFileSync(
        "initdb",
        ["-D", data, "-A", "trust", "-U", "bi_test", "--encoding=UTF8"],
        { stdio: "pipe" },
      );
      ctl(
        "-l",
        path.join(dir, "pg.log"),
        "-o",
        `-k ${dir} -p 54681 -c listen_addresses=''`,
        "-w",
        "start",
      );
      started = true;
      t.mock.method(pool, "connect", db.connect.bind(db));
      t.mock.method(pool, "query", db.query.bind(db));
      await db.query(`CREATE TABLE stores(brand_key text,store_key text,display_name text);
      INSERT INTO stores VALUES ('dunn_brothers','023','Elk River'),('dunn_brothers','227','Hudson Downtown'),('another_brand','023','Wrong name')`);
      await db.query(
        readFileSync(
          path.resolve(
            __dirname,
            "../../../migrations/0086_dunn_xformity_item_sales.sql",
          ),
          "utf8",
        ),
      );
      assert.equal(await saveBiStoreDay(initial), true);
      await saveBiStoreDay({
        ...initial,
        storeId: 227,
        items: [
          {
            code: "111",
            name: "Other store product",
            quantity: "1",
            netSales: "2.00",
          },
        ],
      });
      assert.equal(
        await saveBiStoreDay({
          ...initial,
          fetchedAt: "2026-03-14T08:59:59Z",
          items: [],
        }),
        false,
      );
      await assert.rejects(
        saveBiStoreDay({
          ...initial,
          items: [...initial.items, ...initial.items],
        }),
        /duplicate/,
      );
      assert.deepEqual(await getBiItemSalesAvailability([23, 227]), {
        availableFrom: "2026-03-13",
        availableThrough: "2026-03-13",
        updatedAt: initial.fetchedAt,
      });
      assert.equal(
        (await searchBiItemSalesCatalog({ storeIds: [23], ids: ["111"] })).items
          .length,
        0,
      );
      const catalog = await searchBiItemSalesCatalog({
        storeIds: [23],
        search: "tns bis",
      });
      assert.equal(catalog.items[0].itemId, selection.itemId);
      assert.equal(
        (await searchBiItemSalesCatalog({ storeIds: [23], search: "998877" }))
          .items.length,
        1,
      );
      const input = {
        storeIds: [23, 227],
        startDate: "2026-03-13",
        endDate: "2026-03-14",
        items: [selection],
      };
      const result = await buildBiItemSalesCsv(input);
      assert.equal(result.rowCount, 4);
      assert.match(
        result.csv,
        /2026-03-13,23,Elk River,998877,TNS Biscuit,2,4\.7955,available,,,xformity/,
      );
      assert.match(
        result.csv,
        /2026-03-13,227,Hudson Downtown,998877,TNS Biscuit,0,0\.00,available,,,xformity/,
      );
      assert.match(
        result.csv,
        /2026-03-14,23,Elk River,998877,TNS Biscuit,,,missing_store_data,,,xformity/,
      );
      assert.equal(
        await saveBiStoreDay({
          ...initial,
          fetchedAt: "2026-03-15T12:00:00Z",
          items: [],
        }),
        true,
      );
      assert.equal(
        (await searchBiItemSalesCatalog({ storeIds: [23], ids: ["998877"] }))
          .items.length,
        0,
      );
      assert.match(
        (await buildBiItemSalesCsv(input)).csv,
        /2026-03-13,23,Elk River,998877,Item 998877,0,0\.00,available/,
      );
    } finally {
      await db.end();
      if (started) ctl("-m", "immediate", "-w", "stop");
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
