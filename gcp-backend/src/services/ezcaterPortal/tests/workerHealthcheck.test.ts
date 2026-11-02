import assert from "node:assert/strict";
import test from "node:test";
import { checkWorkerHealth } from "../../../scripts/check_ezcater_worker";

test("idle healthcheck uses local liveness without importing or querying a database", async () => {
  for (const online of [true, false]) {
    const result = await checkWorkerHealth({
      idleEnabled: () => true,
      localStatus: async () => online,
      legacyStatus: async () => {
        throw new Error("must not query database");
      },
    });
    assert.equal(result, online);
  }
  assert.equal(require.cache[require.resolve("../../../config/db")], undefined);
});

test("flag off retains the existing SQL healthcheck route", async () => {
  let calls = 0;
  assert.equal(
    await checkWorkerHealth({
      idleEnabled: () => false,
      localStatus: async () => {
        throw new Error("must use legacy health");
      },
      legacyStatus: async () => {
        calls++;
        return true;
      },
    }),
    true,
  );
  assert.equal(calls, 1);
});
