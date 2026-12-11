import { useRouter } from "next/router";
import { useMemo } from "react";

import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";

import { plumIngestionBrands, type PlumIngestionBrandKey } from "../api/types";

export function usePlumIngestionBrandAccess() {
  const router = useRouter();
  const auth = useRequireAuth({ redirectIfNoBrand: false });
  const availableBrands = useMemo(
    () => plumIngestionBrands(auth.capabilities),
    [auth.capabilities],
  );

  const requested = Array.isArray(router.query.brand)
    ? router.query.brand[0]
    : router.query.brand;
  const brandKey =
    availableBrands.find((brand) => brand === requested) ??
    availableBrands.find((brand) => brand === auth.selectedBrand) ??
    availableBrands[0];

  function selectBrand(brand: PlumIngestionBrandKey) {
    if (brand === brandKey || !availableBrands.includes(brand)) return;
    void router.replace(
      { pathname: router.pathname, query: { ...router.query, brand } },
      undefined,
      { shallow: true },
    );
  }

  if (!router.isReady || auth.checking || !brandKey) return null;
  return { brandKey, availableBrands, selectBrand };
}

export type PlumIngestionBrandSelection = NonNullable<
  ReturnType<typeof usePlumIngestionBrandAccess>
>;
