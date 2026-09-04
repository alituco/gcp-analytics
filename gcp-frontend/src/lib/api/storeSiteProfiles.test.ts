import assert from "node:assert/strict";
import test from "node:test";

import { updateStoreSiteProfileTags } from "./storeSiteProfiles";

test("tag updates use the dedicated endpoint and narrow request body", async (t) => {
  let requestUrl = "";
  let requestInit: RequestInit | undefined;

  t.mock.method(
    globalThis,
    "fetch",
    async (input: URL | RequestInfo, init?: RequestInit) => {
      requestUrl = String(input);
      requestInit = init;
      return new Response(
        JSON.stringify({
          ok: true,
          brand: "dunn_brothers",
          profile: { storeId: 42, displayName: "Test Store" },
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      );
    },
  );

  await updateStoreSiteProfileTags(42, {
    brandKey: "dunn_brothers",
    tags: ["Drive Thru", "Corporate"],
  });

  assert.equal(requestUrl, "/api/store-site-profiles/42/tags");
  assert.equal(requestInit?.method, "PUT");
  assert.equal(requestInit?.credentials, "include");
  assert.deepEqual(JSON.parse(String(requestInit?.body)), {
    brandKey: "dunn_brothers",
    tags: ["Drive Thru", "Corporate"],
  });
});
