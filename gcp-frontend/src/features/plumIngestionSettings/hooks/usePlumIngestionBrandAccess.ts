import { useRouter } from "next/router";
import { useMemo } from "react";

import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";

import type { PlumIngestionBrandKey } from "../api/types";

const BRAND_CAPABILITY: Record<PlumIngestionBrandKey, string> = {
  rusty_taco: "rusty.plum.admin",
  dunn_brothers: "dunn.plum.admin",
  mooyah: "mooyah.plum.admin",
};

export function usePlumIngestionBrandAccess() {
  const router = useRouter();
  const auth = useRequireAuth({ redirectIfNoBrand: false });
  const availableBrands = useMemo(
    () =>
      (["rusty_taco", "dunn_brothers", "mooyah"] as const).filter(
        (brand) =>
          auth.accessibleBrands.includes(brand) &&
          auth.capabilities.includes(BRAND_CAPABILITY[brand]),
      ),
    [auth.accessibleBrands, auth.capabilities],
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
