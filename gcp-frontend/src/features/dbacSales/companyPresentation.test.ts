import test from "node:test";
import assert from "node:assert/strict";
import {
  companyName,
  createdCompany,
  sameCompanyName,
} from "./companyPresentation";

test("duplicate company names ignore case and extra whitespace", () => {
  assert.equal(companyName("  Coffee   Mills \n "), "Coffee Mills");
  assert(sameCompanyName("coffee mills", " Coffee   Mills "));
  assert(!sameCompanyName("Coffee Mills", "Coffee Mill"));
});

test("a confirmed company supplies its real account ID for customer linking", () => {
  const account = createdCompany(
    {
      id: "created-account-id",
      name: " New   Company ",
      channel: "wholesale",
      requireReview: false,
      revision: 1,
    },
    "New Company",
    "wholesale",
  );
  assert.deepEqual(account, {
    id: "created-account-id",
    name: "New Company",
    channel: "wholesale",
    requireReview: false,
    revision: 1,
    customerCount: 0,
  });
});

test("missing or mismatched save decisions cannot silently link the wrong company", () => {
  const valid = {
    id: "account-id",
    name: "New Company",
    channel: "wholesale",
    requireReview: false,
  };
  for (const value of [
    undefined,
    null,
    { ...valid, id: "" },
    { ...valid, name: "Other Company" },
    { ...valid, channel: "cpg" },
    { ...valid, requireReview: true },
  ])
    assert.equal(createdCompany(value, "New Company", "wholesale"), null);
});
