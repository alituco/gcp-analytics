import assert from "node:assert/strict";
import test from "node:test";
import {
  nextAccountIndex,
  parseDirectory,
  type DirectoryAccount,
} from "./model";

const account = (id: number, canSwitch = true): DirectoryAccount => ({
  id,
  email: `person-${id}@example.invalid`,
  displayName: `Person ${id}`,
  isActive: true,
  authorizationVersion: 2,
  canSwitch,
});

test("palette selection skips unavailable accounts and wraps in either direction", () => {
  const accounts = [
    account(1, false),
    account(2),
    account(3, false),
    account(4),
  ];
  assert.equal(nextAccountIndex(accounts, -1, 1), 1);
  assert.equal(nextAccountIndex(accounts, 1, 1), 3);
  assert.equal(nextAccountIndex(accounts, 3, 1), 1);
  assert.equal(nextAccountIndex(accounts, -1, -1), 3);
  assert.equal(nextAccountIndex(accounts, 3, -1), 1);
  assert.equal(nextAccountIndex(accounts, 1, -1), 3);
  assert.equal(nextAccountIndex([account(1, false)], -1, 1), -1);
  assert.equal(nextAccountIndex([], -1, 1), -1);
});

test("directory retains authoritative availability and cursor without inferring roles", () => {
  const unavailable = {
    ...account(2, false),
    unavailableReason: "Account disabled",
    isActive: false,
  };
  const directory = {
    accounts: [account(1), unavailable],
    nextCursor: "next-page",
  };
  assert.deepEqual(parseDirectory(directory), directory);
  assert.deepEqual(parseDirectory({ accounts: [], nextCursor: null }), {
    accounts: [],
    nextCursor: null,
  });
});

test("directory fails closed for ambiguous identities and contradictory availability", () => {
  for (const accounts of [
    [account(1), account(1)],
    [{ ...account(1), id: "1" }],
    [{ ...account(1), id: -1 }],
    [{ ...account(1), email: " " }],
    [{ ...account(1), canSwitch: "true" }],
    [{ ...account(1), isActive: false }],
    [{ ...account(1), authorizationVersion: 3 }],
    [null],
  ]) {
    assert.throws(() => parseDirectory({ accounts, nextCursor: null }));
  }
  assert.throws(() => parseDirectory({ accounts: [account(1)] }));
});
