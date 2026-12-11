import assert from "node:assert/strict";
import { createRequire, Module } from "node:module";
import type { AddressInfo } from "node:net";
import test from "node:test";
import jwt from "jsonwebtoken";
import { pool } from "../config/db";
import type { DbUser } from "../repositories/users.repo";

test("Legacy compatibility preserves Dunn Item Sales for standard users and keeps Rusty Item Sales disabled", async (t) => {
  const previous = process.env.ACCESS_REQUIRE_V2;
  process.env.ACCESS_REQUIRE_V2 = "false";
  t.after(() => {
    if (previous === undefined) delete process.env.ACCESS_REQUIRE_V2;
    else process.env.ACCESS_REQUIRE_V2 = previous;
  });
  const req = createRequire(__filename);
  const user: DbUser = {
    id: 72,
    email: "viewer@example.test",
    role: "viewer",
    password_hash: "unused",
    franchisee_id: 200,
    is_active: true,
    authorization_version: 1,
    access_profile: "standard",
  };
  let brands = ["dunn_brothers", "rusty_taco"];
  const dataCalls: Array<{ name: string; args: unknown[] }> = [];
  const group = {
    id: 5,
    name: "Shared bakery items",
    version: 2,
    items: [{ itemId: "100", itemName: "Muffin", buttonNames: ["Muffin"] }],
    defaultStoreIds: [109],
    createdAt: "2026-10-01T00:00:00Z",
    updatedAt: "2026-10-02T00:00:00Z",
    createdByEmail: "other-user@example.test",
    updatedByEmail: "other-user@example.test",
    archivedAt: null,
  };
  const record =
    (name: string, result: unknown) =>
    async (...args: unknown[]) => {
      dataCalls.push({ name, args });
      return result;
    };

  // Exercise the real app, JWT verification, current-user authorization,
  // route registration and controllers without database or Athena access.
  t.mock.method(pool, "query", async (query: unknown, values?: unknown[]) => {
    const sql = String(query);
    if (/FROM public\.dbac_access_grants/i.test(sql)) return { rows: [] };
    if (/FROM\s+users\b/i.test(sql)) return { rows: [user] };
    if (/ORDER BY brand_key/i.test(sql)) {
      return { rows: brands.map((brand_key) => ({ brand_key })) };
    }
    if (/\)\s+base\s+LEFT\s+JOIN\s+public\.store_site_profile/i.test(sql)) {
      assert.equal(values?.[0], 200);
      return {
        rows: [
          {
            id: 300,
            store_key: "00109",
            brand_key: values?.[1],
            display_name: "Authorized store",
            owner_franchisee_id: 200,
            is_active: true,
            comp: true,
            tags: [],
          },
        ],
      };
    }
    throw new Error(`Unexpected database query: ${sql}`);
  });

  const repository = req(
    "../repositories/dunnItemSales.repo",
  ) as typeof import("../repositories/dunnItemSales.repo");
  const service = req(
    "../services/dunn/itemSales/itemSales.service",
  ) as typeof import("../services/dunn/itemSales/itemSales.service");
  const replacements: [string, unknown][] = [
    [
      "../repositories/dunnItemSales.repo",
      {
        ...repository,
        listDunnItemSalesGroups: record("groups", [group]),
        getDunnItemSalesGroup: record("group", group),
        listDunnItemSalesStores: record("stores", [
          { id: 109, name: "Authorized store" },
        ]),
        createDunnItemSalesGroup: record("create", group),
        updateDunnItemSalesGroup: record("update", { ...group, version: 3 }),
        archiveDunnItemSalesGroup: record("archive", {
          ...group,
          version: 3,
          archivedAt: "2026-10-03T00:00:00Z",
        }),
        listDunnItemSalesAudit: record("audit", {
          entries: [],
          nextCursor: null,
        }),
      },
    ],
    [
      "../services/dunn/itemSales/itemSales.service",
      {
        ...service,
        getDunnItemSalesAvailability: record("availability", {
          availableThrough: "2026-10-02",
        }),
        searchDunnItemSalesCatalog: record("catalog", {
          items: [],
          availableThrough: "2026-10-02",
          truncated: false,
        }),
        buildDunnItemSalesCsv: record("export", {
          csv: "business_date,store_number\r\n2026-10-01,109\r\n",
          rowCount: 1,
          filename: "Dunn_Item_Sales.csv",
          availableThrough: "2026-10-02",
          generatedAt: "2026-10-03T00:00:00Z",
          warnings: [],
        }),
      },
    ],
  ];
  for (const [name, value] of replacements) {
    const id = req.resolve(name),
      old = req.cache[id];
    req.cache[id] = Object.assign(new Module(id), {
      exports: value,
      loaded: true,
    });
    t.after(() => {
      if (old) req.cache[id] = old;
      else delete req.cache[id];
    });
  }

  const { env } = req("../config/env") as typeof import("../config/env");
  const { createApp } = req("../app") as typeof import("../app");
  const server = createApp().listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  t.after(
    () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }),
  );
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const cookie = `${env.COOKIE_NAME}=${jwt.sign({ sub: user.id, role: "admin", email: "stale@example.test" }, env.JWT_SECRET)}`;
  const call = (
    path: string,
    method = "GET",
    body: unknown = {},
    signedIn = true,
  ) =>
    fetch(`${base}${path}`, {
      method,
      headers: {
        ...(signedIn ? { Cookie: cookie } : {}),
        "Content-Type": "application/json",
      },
      ...(["POST", "PUT", "DELETE"].includes(method)
        ? { body: JSON.stringify(body) }
        : {}),
    });
  const endpoints = [
    ["GET", "bootstrap"],
    ["GET", "groups"],
    ["GET", "audit"],
    ["GET", "groups/5/audit"],
    ["POST", "groups"],
    ["PUT", "groups/5"],
    ["DELETE", "groups/5"],
    ["POST", "catalog"],
    ["POST", "export"],
  ];
  for (const [method, path] of endpoints) {
    assert.equal(
      (await call(`/rusty/item-sales/${path}`, method)).status,
      404,
      `Rusty ${method} ${path} stays unmounted`,
    );
    assert.equal(
      (await call(`/dunn/item-sales/${path}`, method, {}, false)).status,
      401,
      `Dunn ${method} ${path} requires authentication`,
    );
  }
  assert.equal(dataCalls.length, 0);
  assert.equal(
    (await call("/rusty/hello")).status,
    200,
    "existing Rusty routes remain mounted",
  );
  assert.equal((await call("/rusty/hello", "GET", {}, false)).status, 401);

  const bootstrap = await call("/dunn/item-sales/bootstrap");
  assert.equal(bootstrap.status, 200);
  assert.equal(bootstrap.headers.get("cache-control"), "no-store");
  assert.deepEqual((await bootstrap.json()).stores, [
    { id: 109, name: "Authorized store" },
  ]);
  assert.deepEqual(dataCalls.find((entry) => entry.name === "stores")?.args, [
    [109],
  ]);
  assert.equal((await call("/dunn/item-sales/groups")).status, 200);
  assert.equal((await call("/dunn/item-sales/audit")).status, 200);
  assert.equal((await call("/dunn/item-sales/groups/5/audit")).status, 200);
  const input = {
    name: group.name,
    items: group.items,
    defaultStoreIds: [109],
    version: 2,
    actorEmail: "spoofed@example.test",
  };
  assert.equal(
    (await call("/dunn/item-sales/groups", "POST", input)).status,
    201,
  );
  assert.equal(
    (await call("/dunn/item-sales/groups/5", "PUT", input)).status,
    200,
    "ordinary viewers can edit another user's shared group",
  );
  assert.deepEqual(
    dataCalls.find((entry) => entry.name === "update")?.args[3],
    { id: user.id, email: user.email },
  );
  assert.equal(
    (await call("/dunn/item-sales/groups/5", "DELETE", { version: 2 })).status,
    200,
  );
  assert.equal(
    (
      await call("/dunn/item-sales/catalog", "POST", {
        storeIds: [109],
        search: "Muffin",
      })
    ).status,
    200,
  );
  const exported = await call("/dunn/item-sales/export", "POST", {
    storeIds: [109],
    items: group.items,
    startDate: "2026-10-01",
    endDate: "2026-10-02",
  });
  assert.equal(exported.status, 200);
  assert.match(exported.headers.get("content-type") ?? "", /^text\/csv/);
  assert.deepEqual(
    (
      dataCalls.find((entry) => entry.name === "export")?.args[0] as {
        storeIds: number[];
      }
    ).storeIds,
    [109],
  );

  dataCalls.length = 0;
  for (const path of ["catalog", "export"]) {
    assert.equal(
      (
        await call(`/dunn/item-sales/${path}`, "POST", {
          storeIds: [109, 999],
          items: group.items,
          startDate: "2026-10-01",
          endDate: "2026-10-02",
        })
      ).status,
      403,
    );
  }
  assert.equal(
    dataCalls.length,
    0,
    "out-of-scope stores are denied before querying sales",
  );
  for (const denied of ["wrong_brand", "dbac", "inactive"] as const) {
    brands =
      denied === "wrong_brand"
        ? ["rusty_taco"]
        : ["dunn_brothers", "rusty_taco"];
    user.access_profile = denied === "dbac" ? "dbac_reporting" : "standard";
    user.is_active = denied !== "inactive";
    for (const [method, path] of endpoints) {
      assert.equal(
        (await call(`/dunn/item-sales/${path}`, method, input)).status,
        403,
        `${denied}: ${method} ${path}`,
      );
    }
  }
  assert.equal(
    dataCalls.length,
    0,
    "denied identities cannot read or mutate shared groups",
  );
});
