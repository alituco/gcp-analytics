import assert from "node:assert/strict";
import { test } from "node:test";
import type { NextApiRequest, NextApiResponse } from "next";
import pdfProxy from "../../../pages/api/rusty/plum/daily-flash-pdf";
import settingsProxy from "../../../pages/api/rusty/plum/settings";
import { privateProxyResponse, proxyAuthHeaders } from "./proxyAuthHeaders";

test("proxy forwards the exact target alongside the actor cookie and actual Origin", () => {
  assert.deepEqual(
    proxyAuthHeaders({
      cookie: "session=synthetic-actor",
      origin: "https://dashboard.example.invalid",
      "x-access-context": "account",
      "x-act-as-user": "14",
    }),
    {
      Cookie: "session=synthetic-actor",
      Origin: "https://dashboard.example.invalid",
      "X-Access-Context": "account",
      "X-Act-As-User": "14",
    },
  );
  assert.deepEqual(proxyAuthHeaders({}), {});
});

test("ambiguous and malformed targets cannot fall back to the real actor", () => {
  for (const target of [
    "",
    "0",
    "-1",
    "01",
    " 14",
    "14 ",
    "14, 15",
    "1e2",
    "1.0",
    "9007199254740992",
    ["14"],
    ["14", "15"],
  ]) {
    assert.throws(
      () => proxyAuthHeaders({ "x-act-as-user": target }),
      /Invalid impersonation header/,
    );
  }
});

function response(vary?: string | string[]) {
  const headers = new Map<string, string | string[] | number>();
  if (vary) headers.set("vary", vary);
  const captured = { status: 200, body: undefined as unknown, headers };
  const res = {
    status(value: number) {
      captured.status = value;
      return this;
    },
    getHeader(name: string) {
      return headers.get(name.toLowerCase());
    },
    setHeader(name: string, value: string | string[] | number) {
      headers.set(name.toLowerCase(), value);
      return this;
    },
    send(value: unknown) {
      captured.body = value;
      return this;
    },
    json(value: unknown) {
      captured.body = value;
      return this;
    },
  } as unknown as NextApiResponse;
  return { captured, res };
}

function assertPrivateResponse(
  headers: Map<string, string | string[] | number>,
) {
  assert.equal(headers.get("cache-control"), "private, no-store");
  const vary = String(headers.get("vary"))
    .toLowerCase()
    .split(",")
    .map((field) => field.trim());
  for (const field of ["cookie", "x-act-as-user", "x-access-context"])
    assert(vary.includes(field));
}

test("private proxy headers preserve existing Vary fields without duplicating identities", () => {
  const { captured, res } = response(["Accept-Encoding", "cookie"]);
  res.setHeader("Cache-Control", "public, max-age=3600");
  privateProxyResponse(res);
  privateProxyResponse(res);
  assertPrivateResponse(captured.headers);
  assert.equal(
    captured.headers.get("vary"),
    "Accept-Encoding, cookie, X-Act-As-User, X-Access-Context",
  );
  res.setHeader("Vary", "*");
  privateProxyResponse(res);
  assert.equal(captured.headers.get("vary"), "*");
});

test("actual PDF proxy keeps target identity on the upstream download", async (t) => {
  let calls = 0;
  t.mock.method(
    globalThis,
    "fetch",
    async (_url: RequestInfo | URL, init: RequestInit) => {
      calls++;
      const headers = new Headers(init.headers);
      assert.equal(headers.get("X-Act-As-User"), "14");
      assert.equal(headers.get("Cookie"), "session=synthetic-actor");
      return new Response("synthetic scoped PDF", {
        headers: { "Content-Type": "application/pdf" },
      });
    },
  );
  const { captured, res } = response("Accept-Encoding");
  await pdfProxy(
    {
      method: "POST",
      headers: { cookie: "session=synthetic-actor", "x-act-as-user": "14" },
      body: { asOf: "2026-11-01" },
    } as unknown as NextApiRequest,
    res,
  );
  assert.equal(calls, 1);
  assert.equal(captured.status, 200);
  assertPrivateResponse(captured.headers);
  assert.match(String(captured.headers.get("vary")), /Accept-Encoding/);
  assert.equal(
    Buffer.from(captured.body as Uint8Array).toString(),
    "synthetic scoped PDF",
  );
});

test("actual PDF proxy sends no actor cookie upstream for duplicate target headers", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    throw new Error("Must not run");
  });
  t.mock.method(console, "error", () => {});
  const { captured, res } = response();
  await pdfProxy(
    {
      method: "POST",
      headers: {
        cookie: "session=synthetic-actor",
        "x-act-as-user": ["14", "15"],
      },
      body: { asOf: "2026-11-01" },
    } as unknown as NextApiRequest,
    res,
  );
  assert.equal(calls, 0);
  assert.equal(captured.status, 502);
  assertPrivateResponse(captured.headers);
  assert.equal((captured.body as { error: string }).error, "proxy_failed");
});

test("actual JSON proxy sends target identity and returns a private response", async (t) => {
  let calls = 0;
  const { captured, res } = response("Accept-Encoding");
  t.mock.method(
    globalThis,
    "fetch",
    async (_url: RequestInfo | URL, init: RequestInit) => {
      calls++;
      // Privacy headers are present before the upstream request starts.
      assertPrivateResponse(captured.headers);
      assert.equal(new Headers(init.headers).get("X-Act-As-User"), "14");
      return Response.json(
        { synthetic: true },
        { headers: { "Cache-Control": "public, max-age=3600" } },
      );
    },
  );
  await settingsProxy(
    {
      method: "GET",
      headers: { cookie: "session=synthetic-actor", "x-act-as-user": "14" },
    } as unknown as NextApiRequest,
    res,
  );
  assert.equal(calls, 1);
  assert.equal(captured.status, 200);
  assertPrivateResponse(captured.headers);
  assert.deepEqual(JSON.parse(String(captured.body)), { synthetic: true });
});

test("method rejection is private and does not forward the actor cookie", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    throw new Error("Must not run");
  });
  const { captured, res } = response();
  await pdfProxy(
    { method: "GET", headers: {} } as unknown as NextApiRequest,
    res,
  );
  assert.equal(captured.status, 405);
  assert.equal(calls, 0);
  assertPrivateResponse(captured.headers);
});
