import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";

import { createDunnItemSalesExportProxy } from "./exportProxy";

async function listen(t: TestContext, handler: RequestListener) {
  const server = createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

test("export relays the exact POST, session context, CSV bytes and download metadata", async (t) => {
  const csv = 'item,quantity\r\n"Crème, 10 oz",2\r\n';
  const selection = JSON.stringify({ storeIds: [23], groupId: 5 });
  let forwardedId: string | undefined;
  const upstream = await listen(t, async (req, res) => {
    assert.equal(req.method, "POST");
    assert.equal(
      req.url,
      "/api/dunn/item-sales/export?groupCodeSystem=xformity",
    );
    assert.equal(req.headers.cookie, "session=test");
    assert.equal(req.headers.origin, "https://dashboard.example");
    assert.equal(req.headers.referer, "https://dashboard.example/items");
    assert.equal(req.headers["x-access-context"], "example");
    assert.equal(req.headers["x-act-as-user"], "42");
    assert.equal(req.headers["content-type"], "application/json");
    forwardedId = String(req.headers["x-request-id"]);
    assert.match(forwardedId, /^[a-f0-9-]{36}$/);
    assert.notEqual(forwardedId, "client-controlled");
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    assert.equal(Buffer.concat(chunks).toString(), selection);
    res.writeHead(200, {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": 'attachment; filename="items.csv"',
      "content-length": Buffer.byteLength(csv),
      "x-export-row-count": "1",
      "x-export-generated-at": "2026-12-08T15:10:00Z",
      "x-export-warnings": "%5B%5D",
      "x-data-available-through": "2026-12-07",
    });
    res.end(csv);
  });
  const url = await listen(t, createDunnItemSalesExportProxy(upstream));
  const response = await fetch(`${url}?groupCodeSystem=xformity`, {
    method: "POST",
    headers: {
      cookie: "session=test",
      origin: "https://dashboard.example",
      referer: "https://dashboard.example/items",
      "x-access-context": "example",
      "x-act-as-user": "42",
      "x-request-id": "client-controlled",
      "content-type": "application/json",
    },
    body: selection,
  });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), csv);
  assert.equal(
    response.headers.get("content-disposition"),
    'attachment; filename="items.csv"',
  );
  assert.equal(response.headers.get("content-type"), "text/csv; charset=utf-8");
  assert.equal(response.headers.get("x-export-row-count"), "1");
  assert.equal(
    response.headers.get("x-export-generated-at"),
    "2026-12-08T15:10:00Z",
  );
  assert.equal(response.headers.get("x-export-warnings"), "%5B%5D");
  assert.equal(response.headers.get("x-data-available-through"), "2026-12-07");
  assert.equal(response.headers.get("x-request-id"), forwardedId);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.match(
    response.headers.get("vary")!,
    /Cookie.*X-Act-As-User.*X-Access-Context/,
  );
});

test("proxy rejects invalid account context and preserves backend auth and timeout errors", async (t) => {
  let calls = 0;
  const upstream = await listen(t, (req, res) => {
    calls++;
    assert.equal(req.headers.origin, undefined);
    res.writeHead(req.headers.cookie ? 504 : 401, {
      "Content-Type": "application/json",
    });
    res.end(
      JSON.stringify({
        error: req.headers.cookie ? "export_query_timeout" : "unauthorized",
      }),
    );
  });
  const url = await listen(t, createDunnItemSalesExportProxy(upstream));
  const method = await fetch(url);
  assert.equal(method.status, 405);
  assert.equal(method.headers.get("allow"), "POST");
  const invalid = await fetch(url, {
    method: "POST",
    headers: { "x-act-as-user": "bad" },
  });
  assert.equal(invalid.status, 400);
  assert.equal(calls, 0);
  const denied = await fetch(url, { method: "POST" });
  assert.equal(denied.status, 401);
  assert.equal((await denied.json()).error, "unauthorized");
  const expired = await fetch(url, {
    method: "POST",
    headers: { cookie: "session=test" },
  });
  assert.equal(expired.status, 504);
  assert.equal((await expired.json()).error, "export_query_timeout");
});

test(
  "deadline returns a structured 504 and closes the upstream connection",
  { timeout: 5000 },
  async (t) => {
    let upstreamClosed!: () => void;
    const closed = new Promise<void>((resolve) => {
      upstreamClosed = resolve;
    });
    const upstream = await listen(t, (_req, res) => {
      res.on("close", upstreamClosed);
    });
    const url = await listen(t, createDunnItemSalesExportProxy(upstream, 150));
    const response = await fetch(url, { method: "POST" });
    assert.equal(response.status, 504);
    assert.equal((await response.json()).error, "export_proxy_timeout");
    await closed;
  },
);

test(
  "deadline bounds a streaming response even while bytes keep arriving",
  { timeout: 5000 },
  async (t) => {
    const upstream = await listen(t, (_req, res) => {
      res.writeHead(200, { "content-type": "text/csv" });
      res.write("first\n");
      const interval = setInterval(() => res.write("more\n"), 25);
      res.on("close", () => clearInterval(interval));
    });
    const url = await listen(t, createDunnItemSalesExportProxy(upstream, 200));
    const response = await fetch(url, { method: "POST" });
    assert.equal(response.status, 200);
    await assert.rejects(response.text());
  },
);

test(
  "abandoning the client request tears down the upstream request",
  { timeout: 5000 },
  async (t) => {
    let received!: () => void;
    let disconnected!: () => void;
    const started = new Promise<void>((resolve) => {
      received = resolve;
    });
    const closed = new Promise<void>((resolve) => {
      disconnected = resolve;
    });
    const upstream = await listen(t, (_req, res) => {
      res.on("close", disconnected);
      received();
    });
    const url = await listen(t, createDunnItemSalesExportProxy(upstream));
    const controller = new AbortController();
    const result = fetch(url, { method: "POST", signal: controller.signal });
    await started;
    controller.abort();
    await assert.rejects(result);
    await closed;
  },
);

test(
  "a truncated upstream CSV fails the download",
  { timeout: 5000 },
  async (t) => {
    let truncate!: () => void;
    const upstream = await listen(t, (_req, res) => {
      res.writeHead(200, {
        "content-type": "text/csv",
        "content-length": 1000,
      });
      res.write("first row\n");
      truncate = () => res.destroy();
    });
    const url = await listen(t, createDunnItemSalesExportProxy(upstream));
    const response = await fetch(url, { method: "POST" });
    assert.equal(response.status, 200);
    const body = response.text();
    truncate();
    await assert.rejects(body);
  },
);
