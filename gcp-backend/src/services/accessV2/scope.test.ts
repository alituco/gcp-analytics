import assert from "node:assert/strict";
import test from "node:test";
import { resolveAccessContext } from "./policy";
import {
  coversStoreDateRange,
  intersectDateWindows,
  isBusinessDate,
  isStoreDateAuthorized,
  normalizeDateWindows,
  resolveStoreScope,
} from "./scope";
import {
  ORGANIZATION_A as A,
  ORGANIZATION_B as B,
  ORGANIZATION_C as C,
  currentStore,
  organizationContext,
  snapshot,
} from "./types.fixtures";
import type {
  AccessSnapshot,
  AuthorizedStoreScope,
  OwnershipPeriod,
  ResolvedAccessContext,
  StoreAccessRecord,
  StoreScopeRequest,
} from "./types";

const daily = {
  moduleId: "daily-sales",
  action: "read",
  brandKey: "rusty_taco",
};
const period = (
  organizationId: string,
  startDate: string | null,
  endDateExclusive: string | null,
): OwnershipPeriod => ({
  organizationId,
  startDate,
  endDateExclusive,
  isCurrent: endDateExclusive === null,
  revision: 1,
});
function scope(
  stores: readonly StoreAccessRecord[],
  context = organizationContext(),
  request: StoreScopeRequest = daily,
): AuthorizedStoreScope {
  const result = resolveStoreScope(context, request, stores);
  assert.ok(result.ok, JSON.stringify(result));
  return result.value;
}
function staff(source: AccessSnapshot = snapshot()): ResolvedAccessContext {
  const result = resolveAccessContext(source, { kind: "staff" });
  assert.ok(result.ok);
  return result.value;
}

test("a current owner sees full history; at sale the seller retains only its own dates", () => {
  const original: StoreAccessRecord = {
    ...currentStore(1),
    ownershipPeriods: [
      period(B, "2020-01-01", "2022-01-01"),
      period(A, "2022-01-01", null),
    ],
  };
  const before = scope([original]);
  assert.equal(isStoreDateAuthorized(before, 1, "2010-01-01"), true);
  const sold = {
    ...original,
    ownershipRevision: 2,
    ownershipPeriods: [
      period(B, "2020-01-01", "2022-01-01"),
      period(A, "2022-01-01", "2024-01-01"),
      period(C, "2024-01-01", null),
    ],
  };
  const after = scope([sold]);
  assert.equal(isStoreDateAuthorized(after, 1, "2021-12-31"), false);
  assert.equal(isStoreDateAuthorized(after, 1, "2022-01-01"), true);
  assert.equal(isStoreDateAuthorized(after, 1, "2023-12-31"), true);
  assert.equal(isStoreDateAuthorized(after, 1, "2024-01-01"), false);
  assert.notEqual(before.fingerprint, after.fingerprint);
});

test("reacquisition gives current full history, then contracts to disjoint owned periods on another sale", () => {
  const first = period(A, "2020-01-01", "2021-01-01");
  const gap = period(B, "2021-01-01", "2022-01-01");
  const reacquired: StoreAccessRecord = {
    ...currentStore(1),
    ownershipPeriods: [first, gap, period(A, "2022-01-01", null)],
  };
  assert.equal(
    isStoreDateAuthorized(scope([reacquired]), 1, "2021-05-01"),
    true,
  );
  const sold = scope([
    {
      ...reacquired,
      ownershipPeriods: [
        first,
        gap,
        period(A, "2022-01-01", "2023-01-01"),
        period(C, "2023-01-01", null),
      ],
    },
  ]);
  assert.deepEqual(sold.windows, [
    { storeId: 1, startDate: "2020-01-01", endDateExclusive: "2021-01-01" },
    { storeId: 1, startDate: "2022-01-01", endDateExclusive: "2023-01-01" },
  ]);
  assert.equal(isStoreDateAuthorized(sold, 1, "2021-05-01"), false);
  assert.equal(isStoreDateAuthorized(sold, 1, "2022-05-01"), true);
  assert.equal(
    coversStoreDateRange(sold, 1, {
      startDate: "2020-01-01",
      endDateExclusive: "2023-01-01",
    }),
    false,
  );
});

test("unknown historical start never becomes infinity and does not postpone revocation at sale", () => {
  const owned = {
    ...currentStore(1),
    ownershipPeriods: [period(A, null, null)],
  };
  assert.equal(isStoreDateAuthorized(scope([owned]), 1, "2000-01-01"), true);
  const sold = {
    ...owned,
    ownershipPeriods: [
      period(A, null, "2024-01-01"),
      period(B, "2024-01-01", null),
    ],
  };
  assert.deepEqual(resolveStoreScope(organizationContext(), daily, [sold]), {
    ok: false,
    reason: "no_store_access",
  });
  const withKnownEarlierPeriod = {
    ...sold,
    ownershipPeriods: [
      period(A, "2018-01-01", "2019-01-01"),
      ...sold.ownershipPeriods,
    ],
  };
  assert.deepEqual(scope([withKnownEarlierPeriod]).windows, [
    { storeId: 1, startDate: "2018-01-01", endDateExclusive: "2019-01-01" },
  ]);
});

test("selling the last store leaves confirmed history visible without a current store or an active-store filter", () => {
  const historicalOnly = {
    ...currentStore(1),
    ownershipPeriods: [period(A, "2020-01-01", "2021-01-01")],
  };
  assert.deepEqual(scope([historicalOnly]).windows, [
    { storeId: 1, startDate: "2020-01-01", endDateExclusive: "2021-01-01" },
  ]);
});

test("ownership contradictions fail closed: overlapping periods, multiple current owners and malformed dates", () => {
  const malformed: readonly OwnershipPeriod[][] = [
    [period(A, "2020-01-01", null), period(B, "2023-01-01", null)],
    [period(A, "2020-01-01", "2024-01-01"), period(B, "2023-01-01", null)],
    [period(A, "2024-02-30", null)],
    [period(A, "2024-01-02", "2024-01-01")],
    [{ ...period(A, "2024-01-01", null), isCurrent: false }],
    [{ ...period(A, "2024-01-01", "2024-02-01"), isCurrent: true }],
  ];
  for (const ownershipPeriods of malformed)
    assert.deepEqual(
      resolveStoreScope(organizationContext(), daily, [
        { ...currentStore(1), ownershipPeriods },
      ]),
      { ok: false, reason: "invalid_ownership" },
    );
});

test("viewer store selections narrow organization authority and never accept another business's store", () => {
  const all = [currentStore(1), currentStore(2), currentStore(3, B)];
  assert.deepEqual(
    scope(all, organizationContext("viewer")).windows.map((w) => w.storeId),
    [1],
  );
  assert.deepEqual(
    scope(all).windows.map((w) => w.storeId),
    [1, 2],
  );
  const source = snapshot();
  const badSelection = organizationContext("viewer", {
    memberships: source.memberships.map((m) =>
      m.organizationId === A ? { ...m, selectedStoreIds: [3] } : m,
    ),
  });
  assert.deepEqual(resolveStoreScope(badSelection, daily, all), {
    ok: false,
    reason: "no_store_access",
  });
  assert.deepEqual(
    resolveStoreScope(
      organizationContext(),
      { ...daily, requestedStoreIds: [1, 3] },
      all,
    ),
    { ok: false, reason: "store_forbidden" },
  );
});

test("an explicit empty selection or filter is never all stores; malformed IDs are rejected", () => {
  assert.deepEqual(
    resolveStoreScope(
      organizationContext(),
      { ...daily, requestedStoreIds: [] },
      [currentStore(1)],
    ),
    { ok: false, reason: "no_store_access" },
  );
  const empty = organizationContext("viewer", {
    memberships: snapshot().memberships.map((m) => ({
      ...m,
      selectedStoreIds: [],
    })),
  });
  assert.deepEqual(resolveStoreScope(empty, daily, [currentStore(1)]), {
    ok: false,
    reason: "no_store_access",
  });
  for (const storeId of [
    0,
    -1,
    1.2,
    NaN,
    Infinity,
    Number.MAX_SAFE_INTEGER + 1,
  ])
    assert.deepEqual(
      resolveStoreScope(
        organizationContext(),
        { ...daily, requestedStoreIds: [storeId] },
        [currentStore(1)],
      ),
      { ok: false, reason: "invalid_filter" },
    );
});

test("dynamic organization and corporate scope includes future stores while explicit selections stay fixed", () => {
  const stores = [currentStore(1), currentStore(2)];
  assert.deepEqual(
    scope(stores).windows.map((w) => w.storeId),
    [1, 2],
  );
  assert.deepEqual(
    scope(stores, organizationContext("viewer")).windows.map((w) => w.storeId),
    [1],
  );
  assert.deepEqual(
    scope([...stores, currentStore(3, B)], staff()).windows.map(
      (w) => w.storeId,
    ),
    [1, 2, 3],
  );
  assert.equal(
    resolveStoreScope(staff(), { ...daily, brandKey: "dunn_brothers" }, [
      currentStore(4, A, "dunn_brothers"),
    ]).ok,
    false,
  );
});

test("MOOYAH corporate sales require both explicit brand selection and the individual report grant", () => {
  const profile = snapshot().staffProfiles[0]!;
  const selected = { ...profile, brandKeys: ["mooyah"] };
  const corporate = (p: typeof profile) =>
    staff(snapshot({ staffProfiles: [p] }));
  const stores = [
    currentStore(8, B, "mooyah"),
    currentStore(9, A, "rusty_taco"),
  ];
  for (const moduleId of ["daily-sales", "weekly-sales", "hourly-sales"]) {
    const request = { ...daily, moduleId, brandKey: "mooyah" };
    const limited = {
      ...selected,
      moduleGrants: [{ moduleId, action: "read" }],
    };
    const allowed = corporate(limited);
    assert.deepEqual(
      scope(stores, allowed, request).windows.map((w) => w.storeId),
      [8],
    );
    assert.equal(
      resolveStoreScope(allowed, { ...request, action: "export" }, stores).ok,
      false,
    );
    assert.equal(
      resolveStoreScope(allowed, { ...request, brandKey: "rusty_taco" }, stores)
        .ok,
      false,
    );
    for (const denied of [
      staff(),
      corporate({ ...selected, brandMode: "all" }),
      corporate({ ...selected, profileKind: "custom_staff" }),
      corporate({
        ...selected,
        moduleGrants: selected.moduleGrants.filter(
          (g) => g.moduleId !== moduleId,
        ),
      }),
    ])
      assert.equal(resolveStoreScope(denied, request, stores).ok, false);
  }
  const combined = corporate({
    ...selected,
    brandKeys: ["rusty_taco", "mooyah"],
  });
  assert.ok(resolveStoreScope(combined, daily, stores).ok);
  assert.ok(
    resolveStoreScope(combined, { ...daily, brandKey: "mooyah" }, stores).ok,
  );
  assert.ok(
    resolveStoreScope(
      corporate({ ...profile, brandMode: "all" }),
      daily,
      stores,
    ).ok,
  );
});

test("requested date ranges intersect ownership before aggregation, including partial months and earlier-year data", () => {
  const store = {
    ...currentStore(1),
    ownershipPeriods: [period(A, "2024-01-15", "2024-02-15")],
  };
  const result = scope([store], organizationContext(), {
    ...daily,
    dateRange: { startDate: "2024-01-01", endDateExclusive: "2024-02-01" },
  });
  assert.deepEqual(result.windows, [
    { storeId: 1, startDate: "2024-01-15", endDateExclusive: "2024-02-01" },
  ]);
  assert.equal(
    coversStoreDateRange(result, 1, {
      startDate: "2024-01-01",
      endDateExclusive: "2024-02-01",
    }),
    false,
  );
  assert.equal(
    coversStoreDateRange(result, 1, {
      startDate: "2024-01-15",
      endDateExclusive: "2024-02-01",
    }),
    true,
  );
  assert.equal(isStoreDateAuthorized(result, 1, "2023-01-15"), false);
  const rows = [
    { date: "2024-01-14", sales: 10000 },
    { date: "2024-01-15", sales: 100 },
    { date: "2024-01-31", sales: 200 },
    { date: "2024-02-01", sales: 20000 },
  ];
  assert.equal(
    rows
      .filter((r) => isStoreDateAuthorized(result, 1, r.date))
      .reduce((sum, r) => sum + r.sales, 0),
    300,
  );
  assert.deepEqual(
    resolveStoreScope(
      organizationContext(),
      {
        ...daily,
        dateRange: { startDate: "2025-01-01", endDateExclusive: "2025-02-01" },
      },
      [store],
    ),
    { ok: false, reason: "no_store_access" },
  );
});

test("calendar validation and normalization preserve exact half-open boundaries without duplicate contributions", () => {
  for (const date of ["2024-02-29", "2026-11-15"])
    assert.equal(isBusinessDate(date), true);
  for (const date of [
    "2023-02-29",
    "2024-02-30",
    "2024-13-01",
    "2024-01-01T00:00:00Z",
    "2024-1-1",
    "0000-01-01",
  ])
    assert.equal(isBusinessDate(date), false);
  assert.deepEqual(
    normalizeDateWindows([
      { startDate: "2024-02-01", endDateExclusive: "2024-03-01" },
      { startDate: "2024-01-01", endDateExclusive: "2024-02-01" },
      { startDate: "2024-01-10", endDateExclusive: "2024-01-20" },
    ]),
    {
      ok: true,
      value: [{ startDate: "2024-01-01", endDateExclusive: "2024-03-01" }],
    },
  );
  assert.deepEqual(
    intersectDateWindows([{ startDate: null, endDateExclusive: null }], {
      startDate: "2024-01-01",
      endDateExclusive: "2024-01-02",
    }),
    {
      ok: true,
      value: [{ startDate: "2024-01-01", endDateExclusive: "2024-01-02" }],
    },
  );
  assert.equal(
    normalizeDateWindows([
      { startDate: "2024-01-01", endDateExclusive: "2024-01-01" },
    ]).ok,
    false,
  );
});

test("stable scope fingerprints include user/context/revisions, but unrelated business changes do not affect them", () => {
  const stores = [currentStore(1), currentStore(2), currentStore(3, B)];
  const first = scope(stores);
  assert.equal(
    scope([...stores].reverse(), organizationContext(), {
      ...daily,
      requestedStoreIds: [2, 1, 2],
    }).fingerprint,
    first.fingerprint,
  );
  assert.equal(
    scope([stores[0], stores[1], { ...stores[2], ownershipRevision: 99 }])
      .fingerprint,
    first.fingerprint,
  );
  assert.notEqual(
    scope([{ ...stores[0], ownershipRevision: 2 }, stores[1]]).fingerprint,
    first.fingerprint,
  );
  assert.notEqual(
    scope(stores, { ...organizationContext(), revision: "changed" })
      .fingerprint,
    first.fingerprint,
  );
  assert.notEqual(
    scope(stores, { ...organizationContext(), userId: 2 }).fingerprint,
    first.fingerprint,
  );
  assert.notEqual(scope(stores, staff()).fingerprint, first.fingerprint);
});

test("stable internal store IDs and brand identity prevent external-number or cross-brand confusion", () => {
  const stores = [currentStore(1), currentStore(2, A, "dunn_brothers")];
  assert.equal(isStoreDateAuthorized(scope(stores), 2, "2024-01-01"), false);
  assert.deepEqual(
    resolveStoreScope(
      organizationContext(),
      { ...daily, requestedStoreIds: [2] },
      stores,
    ),
    { ok: false, reason: "store_forbidden" },
  );
  assert.deepEqual(
    resolveStoreScope(organizationContext(), daily, [stores[0], stores[0]]),
    { ok: false, reason: "invalid_snapshot" },
  );
});

test("product/catalog scopes cannot be laundered through a store-date adapter", () => {
  const dunnStaff = staff(
    snapshot({
      staffProfiles: snapshot().staffProfiles.map((profile) => ({
        ...profile,
        brandKeys: ["dunn_brothers"],
      })),
    }),
  );
  assert.deepEqual(
    resolveStoreScope(
      dunnStaff,
      {
        moduleId: "reciprofity-recipes",
        action: "read",
        brandKey: "dunn_brothers",
      },
      [currentStore(1, A, "dunn_brothers")],
    ),
    { ok: false, reason: "scope_adapter_required" },
  );
});
