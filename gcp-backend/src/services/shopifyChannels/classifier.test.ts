import test from "node:test";
import assert from "node:assert/strict";
import {
  classify,
  addressKey,
  signal,
  type Evidence,
  type State,
} from "./classifier";
const evidence = (extra: Partial<Evidence> = {}): Evidence => ({
  orderId: "1",
  orderNumber: "#1001",
  date: "2026-01-01",
  customerId: "gid://shopify/Customer/1",
  identityPresent: true,
  customerName: "Buyer",
  company: null,
  shipping: null,
  billing: null,
  customerTags: [],
  orderTags: [],
  productTitles: ["Coffee"],
  merchandiseValue: 50,
  netMerchandise: 50,
  identityUpdated: "2026-01-01",
  financialUpdated: "2026-01-01",
  ...extra,
});
const state = (): State => ({
  revision: 0,
  accounts: new Map([
    [
      "a",
      {
        id: "a",
        name: "Business",
        channel: "fh_roasted",
        requireReview: false,
        revision: 1,
      },
    ],
  ]),
  bindings: new Map(),
  overrides: new Map(),
  resolutions: new Map(),
  addressAccounts: new Map(),
});
function bind(s: State, extra = {}) {
  s.bindings.set("gid://shopify/Customer/1", {
    customerId: "gid://shopify/Customer/1",
    accountId: "a",
    channel: null,
    requireReview: false,
    acceptedSignals: [],
    ...extra,
  });
}
test("ordinary retail stays E-commerce regardless of merchandise value", () => {
  const s = state();
  assert.equal(
    classify(evidence({ merchandiseValue: 150 }), s).channel,
    "ecomm",
  );
  assert.equal(
    classify(evidence({ merchandiseValue: 150.01, netMerchandise: 0 }), s)
      .channel,
    "ecomm",
  );
  const large = classify(evidence({ merchandiseValue: 2000 }), s);
  assert.equal(large.channel, "ecomm");
  assert.equal(large.method, "default");
  assert.equal(large.reviewNeeded, false);
});
test("missing identity is unresolved, while captured guest retail is allowed", () => {
  assert.equal(
    classify(evidence({ identityPresent: false }), state()).channel,
    "unclassified",
  );
  assert.equal(
    classify(evidence({ customerId: null }), state()).channel,
    "ecomm",
  );
});
test("business evidence flags orders below threshold without auto-approving a channel", () => {
  for (const e of [
    evidence({ customerTags: ["CPG"] }),
    evidence({ orderTags: ["Wholesale Order"] }),
    evidence({ productTitles: ["Wholesale Coffee"] }),
    evidence({ productTitles: ["Coffee (ACH/Invoiced)"] }),
  ]) {
    const c = classify(e, state());
    assert.equal(c.channel, "unclassified");
    assert.equal(c.reviewNeeded, true);
  }
});
test("order override wins over customer category and account default; null account clears inherited account", () => {
  const s = state();
  bind(s);
  assert.equal(classify(evidence(), s).channel, "fh_roasted");
  bind(s, { channel: "wholesale" });
  assert.equal(classify(evidence(), s).channel, "wholesale");
  s.overrides.set("1", { orderId: "1", channel: "ecomm", accountId: null });
  const c = classify(evidence({ orderTags: ["CPG"] }), s);
  assert.equal(c.channel, "ecomm");
  assert.equal(c.accountId, null);
  assert.equal(c.reviewNeeded, false);
});
test("mixed customers stay in review until an individual order is assigned", () => {
  const s = state();
  bind(s, { requireReview: true });
  assert.equal(classify(evidence(), s).channel, "unclassified");
  s.overrides.set("1", { orderId: "1", channel: "cpg", accountId: "a" });
  assert.equal(classify(evidence(), s).channel, "cpg");
  assert.equal(classify(evidence({ orderId: "2" }), s).channel, "unclassified");
});
test("new contradictory tags reopen review but explicit approved evidence is respected", () => {
  const s = state();
  bind(s);
  const e = evidence({ orderTags: ["Wholesale Order"] });
  assert.equal(classify(e, s).channel, "unclassified");
  bind(s, { acceptedSignals: [signal(e)] });
  assert.equal(classify(e, s).channel, "fh_roasted");
  assert.equal(
    classify(evidence({ orderTags: ["CPG"] }), s).channel,
    "unclassified",
  );
});

test("confirmed customer mappings retain their category when current or future tags conflict", () => {
  const s = state();
  s.accounts.get("a")!.channel = "cpg";
  bind(s, { source: "admin" });
  for (const orderTags of [
    ["CPG", "ERI", "Wholesale"],
    ["Wholesale Order"],
    ["New tag", "CPG", "Wholesale"],
  ]) {
    const c = classify(evidence({ orderTags }), s);
    assert.equal(c.channel, "cpg");
    assert.equal(c.reviewNeeded, false);
  }
  bind(s, { source: "admin", channel: "fh_roasted" });
  assert.equal(
    classify(evidence({ orderTags: ["CPG"] }), s).channel,
    "fh_roasted",
  );
  s.overrides.set("1", { orderId: "1", accountId: "a", channel: "wholesale" });
  assert.equal(
    classify(evidence({ orderTags: ["CPG"] }), s).channel,
    "wholesale",
  );
});

test("confirmation preserves explicit per-order review, stale identity and financial flags", () => {
  const s = state();
  bind(s, { source: "admin", requireReview: true });
  assert.equal(classify(evidence(), s).channel, "unclassified");
  bind(s, { source: "admin" });
  const stale = classify(evidence({ financialUpdated: "2026-01-02" }), s);
  assert.equal(stale.channel, "unclassified");
  assert(stale.reasons.includes("identity_pending"));
  const zero = classify(
    evidence({
      merchandiseValue: 0,
      netMerchandise: 0,
      productTitles: ["Coffee (ACH/Invoiced)"],
    }),
    s,
  );
  assert.equal(zero.channel, "fh_roasted");
  assert.deepEqual(zero.reasons, ["missing_invoice_amount"]);
  s.accounts.get("a")!.requireReview = true;
  assert.equal(classify(evidence(), s).channel, "unclassified");
});
test("zero-priced invoiced goods retain their category with a separate financial flag", () => {
  const s = state();
  bind(s);
  const e = evidence({
    netMerchandise: 0,
    merchandiseValue: 0,
    productTitles: ["Coffee ACH/Invoiced"],
  });
  const c = classify(e, s);
  assert.equal(c.channel, "fh_roasted");
  assert.deepEqual(c.reasons, ["missing_invoice_amount"]);
  s.resolutions.set("1", c.evidenceHash);
  assert.equal(classify(e, s).reviewNeeded, false);
  assert.equal(
    classify({ ...e, productTitles: ["Different Coffee ACH/Invoiced"] }, s)
      .reviewNeeded,
    true,
  );
});
test("fully discounted merchandise with original prices is not missing invoice value", () => {
  const s = state();
  bind(s);
  assert.equal(
    classify(
      evidence({
        netMerchandise: 0,
        merchandiseValue: 500,
        productTitles: ["Coffee ACH/Invoiced"],
      }),
      s,
    ).reviewNeeded,
    false,
  );
});
test("financial acknowledgement cannot hide an unresolved category", () => {
  const s = state(),
    e = evidence({ orderTags: ["CPG"] });
  s.resolutions.set("1", classify(e, s).evidenceHash);
  assert.equal(classify(e, s).reviewNeeded, true);
});
test("address suggestions normalize street spelling but preserve suite and ambiguity", () => {
  const address = {
    address1: "100 Main Street",
    address2: "Suite 2",
    zip: "12345-5678",
    countryCodeV2: "US",
  };
  assert.equal(
    addressKey(address),
    addressKey({ ...address, address1: "100 MAIN ST.", zip: "12345" }),
  );
  assert.notEqual(
    addressKey(address),
    addressKey({ ...address, address2: "Suite 3" }),
  );
  const s = state();
  s.addressAccounts.set(addressKey(address)!, new Set(["a"]));
  assert.equal(
    classify(evidence({ shipping: address }), s).suggestedAccountId,
    "a",
  );
  assert.equal(
    classify(evidence({ shipping: address }), s).channel,
    "unclassified",
  );
  s.addressAccounts.get(addressKey(address)!)!.add("b");
  assert.equal(
    classify(evidence({ shipping: address }), s).suggestedAccountId,
    null,
  );
});

test("contradictory CPG and wholesale signals do not cancel each other out", () => {
  const s = state();
  bind(s, { channel: "wholesale" });
  const e = evidence({
    customerTags: ["DBAC", "ERI", "Wholesale"],
    orderTags: ["CPG"],
  });
  assert.equal(classify(e, s).channel, "unclassified");
  assert(classify(e, s).reasons.includes("conflicting_evidence"));
  bind(s, { channel: "wholesale", acceptedSignals: [signal(e)] });
  assert.equal(classify(e, s).channel, "wholesale");
});

test("a newer financial snapshot cannot confirm a stale customer binding", () => {
  const s = state();
  bind(s);
  const e = evidence({ financialUpdated: "2026-02-01" });
  assert.equal(classify(e, s).channel, "unclassified");
  assert(classify(e, s).reasons.includes("identity_pending"));
  s.overrides.set("1", { orderId: "1", accountId: "a", channel: "fh_roasted" });
  assert.equal(classify(e, s).channel, "fh_roasted");
});

test("post-workbook unmapped hints stay flagged but count as default E-commerce", () => {
  const s = state();
  const address = { address1: "1 Main St", zip: "55401", countryCodeV2: "US" };
  s.addressAccounts.set(addressKey(address)!, new Set(["a"]));
  for (const change of [
    { customerTags: ["CPG"] },
    { orderTags: ["Wholesale Order"] },
    { productTitles: ["Wholesale Coffee"] },
    { productTitles: ["Coffee (ACH/Invoiced)"] },
    { shipping: address },
    { identityPresent: false },
    { identityUpdated: null },
  ]) {
    const future = classify(evidence({ date: "2026-10-03", ...change }), s);
    assert.equal(future.channel, "ecomm");
    assert.equal(future.method, "suggestion");
    assert.equal(future.reviewNeeded, true);
    assert(future.reasons.length > 0);
    assert.equal(
      classify(evidence({ date: "2026-10-02", ...change }), s).channel,
      "unclassified",
    );
  }
  bind(s, { source: "admin" });
  assert.equal(
    classify(evidence({ date: "2026-10-03", orderTags: ["CPG"] }), s).channel,
    "fh_roasted",
  );
  s.overrides.set("1", { orderId: "1", accountId: null, channel: "cpg" });
  assert.equal(
    classify(evidence({ date: "2026-10-03", identityPresent: false }), s)
      .channel,
    "cpg",
  );
});
