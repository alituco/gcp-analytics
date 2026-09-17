import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { accountStorage, getPortalAccount } from "../config/accounts";
import {
  accountCredentials,
  validateAccountState,
} from "../auth/portalConnection.service";
import {
  MOOYAH_PORTAL_RECIPIENTS,
  verifiedPortalRecipient,
} from "../config/recipientStoreMappings";

test("Mooyah credentials and session identity cannot fall back to another brand", () => {
  assert.deepEqual(
    accountCredentials("mooyah", {
      mooyah_email: "mooyah@test.example",
      mooyah_password: "test",
      rusty_email: "rusty@test.example",
      rusty_password: "other",
    }),
    { email: "mooyah@test.example", password: "test" },
  );
  assert.throws(() =>
    accountCredentials("mooyah", {
      rusty_email: "rusty@test.example",
      rusty_password: "other",
    }),
  );
  assert.equal(getPortalAccount("mooyah").expectedPortalAccountId, "945902");
  validateAccountState("mooyah", {
    accountKey: "mooyah",
    portalAccountId: "945902",
  });
  assert.throws(() =>
    validateAccountState("mooyah", {
      accountKey: "mooyah",
      portalAccountId: "943610",
    }),
  );
  assert.throws(() =>
    validateAccountState("mooyah", {
      accountKey: "dunn_brothers",
      portalAccountId: "945312",
    }),
  );
  assert.notEqual(accountStorage("mooyah"), accountStorage("dunn_brothers"));
});

test("all 60 Mooyah recipients map to independently seeded store numbers", () => {
  const sql = readFileSync(
    path.join(
      __dirname,
      "../../../migrations/0046_mooyah_ezcater_store_roster.sql",
    ),
    "utf8",
  );
  const keys = Object.values(MOOYAH_PORTAL_RECIPIENTS);
  assert.equal(keys.length, 60);
  assert.equal(new Set(keys).size, 60);
  for (const [recipient, storeKey] of Object.entries(
    MOOYAH_PORTAL_RECIPIENTS,
  )) {
    assert.ok(sql.includes(`('${storeKey}', `));
    assert.deepEqual(verifiedPortalRecipient("mooyah", recipient), {
      brandKey: "mooyah",
      storeKey,
    });
    assert.equal(verifiedPortalRecipient("rusty_taco", recipient), null);
    assert.equal(verifiedPortalRecipient("dunn_brothers", recipient), null);
  }
  assert.equal(verifiedPortalRecipient("mooyah", "unknown"), null);
});
