import assert from "node:assert/strict";
import test from "node:test";
import {
  createItemSalesApi,
  csvDownloadName,
  fetchItemGroupAudit,
  isStaleItemGroupError,
  ItemSalesApiError,
  saveItemGroup,
} from "./itemSalesApi";

test("duplicate group names remain editable while stale versions require a reload", () => {
  assert.equal(
    isStaleItemGroupError(
      new ItemSalesApiError(
        "A shared group already uses that name. Choose another name.",
        409,
        "name_conflict",
      ),
    ),
    false,
  );
  assert.equal(
    isStaleItemGroupError(
      new ItemSalesApiError(
        "This group changed since you opened it. Reload the group before saving.",
        409,
        "conflict",
      ),
    ),
    true,
  );
  assert.equal(
    isStaleItemGroupError(new ItemSalesApiError("Try another name.", 409)),
    false,
  );
});

test("shared group updates send their saved version and retain a conflict for review", async (context) => {
  const input = {
    name: "Bakery pilot",
    items: [{ itemId: "xf:0123", itemName: "Muffin", buttonNames: ["Muffin"] }],
    defaultStoreIds: [42],
    version: 3,
  };
  const request = context.mock.method(
    globalThis,
    "fetch",
    async (url: unknown, init?: RequestInit) => {
      assert.equal(
        url,
        "/api/dunn/item-sales/groups/7?groupCodeSystem=xformity",
      );
      assert.equal(init?.credentials, "include");
      assert.equal(init?.method, "PUT");
      assert.deepEqual(JSON.parse(String(init?.body)), input);
      return Response.json(
        { error: "conflict", detail: "Another user saved this group." },
        { status: 409 },
      );
    },
  );
  await assert.rejects(saveItemGroup(input, 7), (error: unknown) => {
    assert.ok(error instanceof ItemSalesApiError);
    assert.equal(error.status, 409);
    assert.equal(error.code, "conflict");
    assert.equal(error.message, "Another user saved this group.");
    return true;
  });
  assert.equal(request.mock.callCount(), 1);
});

test("audit pagination requests the durable server history for a group", async (context) => {
  context.mock.method(
    globalThis,
    "fetch",
    async (url: unknown, init?: RequestInit) => {
      assert.equal(
        url,
        "/api/dunn/item-sales/audit?groupId=7&beforeId=150&limit=25&groupCodeSystem=xformity",
      );
      assert.equal(init?.credentials, "include");
      return Response.json({ entries: [], nextCursor: null });
    },
  );
  assert.deepEqual(await fetchItemGroupAudit(7, 150), {
    entries: [],
    nextCursor: null,
  });
});

test("CSV filenames use the server value safely and fall back on malformed encodings", () => {
  assert.equal(
    csvDownloadName(
      "attachment; filename*=UTF-8''Bakery%20pilot.csv",
      "items.csv",
    ),
    "Bakery pilot.csv",
  );
  assert.equal(
    csvDownloadName('attachment; filename="folder/items.csv"', "items.csv"),
    "folder_items.csv",
  );
  assert.equal(
    csvDownloadName("attachment; filename*=UTF-8''bad%encoding", "items.csv"),
    "items.csv",
  );
});

test("brand clients keep concurrent group, catalog and history requests on their own endpoints", async (context) => {
  const paths: string[] = [];
  context.mock.method(
    globalThis,
    "fetch",
    async (url: unknown, init?: RequestInit) => {
      paths.push(String(url));
      assert.equal(init?.credentials, "include");
      return Response.json({
        group: { id: 7 },
        groups: [],
        stores: [],
        items: [],
        entries: [],
        nextCursor: null,
      });
    },
  );
  const dunn = createItemSalesApi("dunn_brothers");
  const rusty = createItemSalesApi("rusty_taco");
  await Promise.all([
    dunn.fetchItemSalesBootstrap(),
    rusty.fetchItemSalesBootstrap(),
    rusty.searchItemSalesCatalog({ storeIds: [3876], search: "taco" }),
    rusty.saveItemGroup(
      { name: "Tacos", items: [], defaultStoreIds: [3876] },
      7,
    ),
    rusty.fetchItemGroupAudit(7),
    rusty.archiveItemGroup(7, 3),
  ]);
  assert.deepEqual(paths, [
    "/api/dunn/item-sales/bootstrap?groupCodeSystem=xformity",
    "/api/rusty/item-sales/bootstrap",
    "/api/rusty/item-sales/catalog",
    "/api/rusty/item-sales/groups/7",
    "/api/rusty/item-sales/audit?groupId=7&limit=25",
    "/api/rusty/item-sales/groups/7",
  ]);
});

test("the BI source routes catalog and bootstrap reads and saves to the shared code-based groups", async (context) => {
  const captured: { path: string; body?: Record<string, unknown> }[] = [];
  context.mock.method(
    globalThis,
    "fetch",
    async (url: unknown, init?: RequestInit) => {
      captured.push({
        path: String(url),
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return Response.json({
        groups: [],
        items: [],
        stores: [],
        group: { id: 7 },
        availableThrough: null,
      });
    },
  );
  const dunn = createItemSalesApi("dunn_brothers");
  await dunn.fetchItemSalesBootstrap("xformity");
  await dunn.searchItemSalesCatalog({
    storeIds: [42],
    search: "biscuit",
    source: "xformity",
    codeSystem: "xformity",
  });
  await dunn.saveItemGroup(
    { name: "Bakery", items: [], defaultStoreIds: [] },
    7,
    "xformity",
  );
  assert.equal(
    captured[0].path,
    "/api/dunn/item-sales/bootstrap?groupCodeSystem=xformity&source=xformity",
  );
  assert.equal(captured[1].body?.source, "xformity");
  assert.equal(
    captured[2].path,
    "/api/dunn/item-sales/groups/7?groupCodeSystem=xformity&source=xformity",
  );
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("switching brand cancels pending old-brand data while allowing the new brand to load", async (context) => {
  const body = deferred<unknown>();
  const reading = deferred<void>();
  let oldSignal: AbortSignal | null | undefined;
  context.mock.method(
    globalThis,
    "fetch",
    async (url: unknown, init?: RequestInit) => {
      if (String(url).includes("/dunn/")) {
        oldSignal = init?.signal;
        const response = Response.json({});
        response.json = () => {
          reading.resolve();
          return body.promise;
        };
        return response;
      }
      return Response.json({
        groups: [],
        stores: [{ id: 3876, name: "Scottsdale" }],
        availableThrough: "2026-11-02",
      });
    },
  );
  const dunn = createItemSalesApi("dunn_brothers");
  const oldLoad = dunn.fetchItemSalesBootstrap();
  await reading.promise;
  dunn.cancelPendingRequests();
  const newLoad =
    await createItemSalesApi("rusty_taco").fetchItemSalesBootstrap();
  assert.equal(oldSignal?.aborted, true);
  assert.deepEqual(newLoad.stores, [{ id: 3876, name: "Scottsdale" }]);
  body.resolve({ groups: [{ id: 1, name: "Old Dunn group" }], stores: [] });
  await assert.rejects(oldLoad, { name: "AbortError" });
});

test("a CSV response arriving after a brand switch does not trigger a stale download", async (context) => {
  const body = deferred<Blob>();
  const reading = deferred<void>();
  context.mock.method(globalThis, "fetch", async (url: unknown) => {
    assert.equal(url, "/api/rusty/item-sales/export");
    const response = new Response("ignored", { status: 200 });
    response.blob = () => {
      reading.resolve();
      return body.promise;
    };
    return response;
  });
  const client = createItemSalesApi("rusty_taco");
  const download = client.downloadItemSalesCsv({
    startDate: "2026-10-28",
    endDate: "2026-10-28",
    storeIds: [3876],
    items: [],
  });
  await reading.promise;
  client.cancelPendingRequests();
  body.resolve(new Blob(["business_date,store_number\n"]));
  // Node has no document; reaching download DOM work would fail this assertion.
  await assert.rejects(download, { name: "AbortError" });
});

test("a client can start fresh requests after development effect cleanup", async (context) => {
  context.mock.method(
    globalThis,
    "fetch",
    async (_url: unknown, init?: RequestInit) => {
      assert.equal(init?.signal?.aborted, false);
      return Response.json({ groups: [], stores: [], availableThrough: null });
    },
  );
  const client = createItemSalesApi("rusty_taco");
  client.cancelPendingRequests();
  assert.deepEqual(await client.fetchItemSalesBootstrap(), {
    groups: [],
    stores: [],
    availableThrough: null,
  });
});

test("a full xFormity list is looked up by code in bounded requests", async (context) => {
  const ids = Array.from({ length: 250 }, (_, i) => String(i + 2000));
  const batches: string[][] = [];
  context.mock.method(
    globalThis,
    "fetch",
    async (url: unknown, init?: RequestInit) => {
      assert.equal(url, "/api/dunn/item-sales/catalog");
      const input = JSON.parse(String(init?.body));
      assert.equal(input.codeSystem, "xformity");
      assert.deepEqual(input.storeIds, [219]);
      assert.ok(input.ids.length <= 200);
      batches.push(input.ids);
      return Response.json({
        items: input.ids.map((code: string) => ({ itemId: `xf:${code}` })),
        availableThrough: "2026-12-07",
        truncated: false,
      });
    },
  );
  const api = createItemSalesApi("dunn_brothers");
  const result = await api.searchItemSalesCatalog({
    storeIds: [219],
    ids,
    codeSystem: "xformity",
  });
  assert.equal(batches.length, 2);
  assert.deepEqual(batches.flat(), ids);
  assert.deepEqual(
    result.items.map((item) => item.itemId),
    ids.map((id) => `xf:${id}`),
  );
});
