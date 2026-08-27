import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { assertEmailDeliveryAllowed } from "./sesSmtp.service";

const originalMode = process.env.EMAIL_DELIVERY_MODE;
const originalAllowlist = process.env.EMAIL_DELIVERY_ALLOWLIST;

afterEach(() => {
  if (originalMode === undefined) delete process.env.EMAIL_DELIVERY_MODE;
  else process.env.EMAIL_DELIVERY_MODE = originalMode;
  if (originalAllowlist === undefined)
    delete process.env.EMAIL_DELIVERY_ALLOWLIST;
  else process.env.EMAIL_DELIVERY_ALLOWLIST = originalAllowlist;
});

describe("email delivery guard", () => {
  it("allows normal production delivery", () => {
    process.env.EMAIL_DELIVERY_MODE = "production";
    assert.doesNotThrow(() =>
      assertEmailDeliveryAllowed(["recipient@example.com"]),
    );
  });

  it("blocks all delivery when disabled", () => {
    process.env.EMAIL_DELIVERY_MODE = "blocked";
    assert.throws(
      () => assertEmailDeliveryAllowed(["recipient@example.com"]),
      /email delivery is disabled/,
    );
  });

  it("allows only explicitly listed staging recipients", () => {
    process.env.EMAIL_DELIVERY_MODE = "allowlist";
    process.env.EMAIL_DELIVERY_ALLOWLIST = "internal@example.com";
    assert.doesNotThrow(() =>
      assertEmailDeliveryAllowed(["Internal User <INTERNAL@example.com>"]),
    );
    assert.throws(
      () => assertEmailDeliveryAllowed(["customer@example.com"]),
      /not permitted by the staging allowlist/,
    );
  });
});
