import assert from "node:assert/strict";
import test from "node:test";
import { customerMappingApi } from "./customerMappingApi";

test("company customer requests scope every page to the selected company and preserve cancellation", async (context) => {
  const calls: { path: string; options?: RequestInit }[] = [];
  context.mock.method(
    globalThis,
    "fetch",
    async (path: string, options?: RequestInit) => {
      calls.push({ path, options });
      return new Response(
        JSON.stringify({
          customers: [],
          total: 21,
          page: Number(new URL(path, "http://local").searchParams.get("page")),
          pageSize: 20,
          hasMore: false,
        }),
      );
    },
  );
  const controller = new AbortController();
  const companyId = "company/1?group=2&name=Brown+Co";
  await customerMappingApi.customers(
    "",
    1,
    controller.signal,
    "mapped",
    companyId,
  );
  const secondPage = await customerMappingApi.customers(
    " Brown & Co ",
    2,
    controller.signal,
    "mapped",
    companyId,
  );

  for (const [index, call] of calls.entries()) {
    const url = new URL(call.path, "http://local");
    assert.equal(url.pathname, "/api/dbac/channels/customers");
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      q: index === 0 ? "" : "Brown & Co",
      page: String(index + 1),
      pageSize: "20",
      filter: "mapped",
      accountId: companyId,
    });
    assert.equal(call.options?.credentials, "include");
    assert.equal(call.options?.signal, controller.signal);
    assert.equal(call.options?.body, undefined);
  }
  assert.equal(secondPage.page, 2);
  assert.equal(secondPage.total, 21);
});

test("ordinary customer searches omit company scope and retain the existing filter contract", async (context) => {
  const queries: URLSearchParams[] = [];
  context.mock.method(globalThis, "fetch", async (path: string) => {
    queries.push(new URL(path, "http://local").searchParams);
    return new Response(JSON.stringify({ customers: [], total: 0 }));
  });
  await customerMappingApi.customers(" #44596 ", 1);
  await customerMappingApi.customers("", 3, undefined, "mapped");
  assert.deepEqual(Object.fromEntries(queries[0]), {
    q: "#44596",
    page: "1",
    pageSize: "20",
    filter: "unmapped",
  });
  assert.deepEqual(Object.fromEntries(queries[1]), {
    q: "",
    page: "3",
    pageSize: "20",
    filter: "mapped",
  });
});
