import assert from "node:assert/strict";
import test from "node:test";
import {
  auditActor,
  auditDescription,
  reviewReason,
  type ChannelAuditEvent,
} from "./channelMapping";

test("mapping history identifies the account that made the change and retains historical fallbacks", () => {
  const event = {
    actor: "42",
    actorDetails: { id: "42", name: "Alex", email: "alex@example.test" },
  } as ChannelAuditEvent;
  assert.equal(auditActor(event), "Alex (alex@example.test)");
  assert.equal(
    auditActor({
      ...event,
      actorDetails: { id: "42", name: null, email: "alex@example.test" },
    }),
    "alex@example.test",
  );
  assert.equal(
    auditActor({ ...event, actor: "workbook-import", actorDetails: undefined }),
    "workbook-import",
  );
  assert.equal(
    auditActor({
      ...event,
      actorDetails: { id: "42", name: null, email: null },
    }),
    "42",
  );
});

test("removed customer links are described as removed and the displayed amount threshold is current", () => {
  assert.equal(
    auditDescription({
      action: "customer",
      before: {
        customerId: "gid://shopify/Customer/123",
        channel: "fh_roasted",
      },
      after: null,
    } as ChannelAuditEvent),
    "Customer 123: Assignment removed",
  );
  assert.equal(
    reviewReason("high_value_unmapped"),
    "Products over $200 before discounts",
  );
});
