import { useMemo } from "react";

import { useRequireAuth } from "@/src/lib/auth/useRequireAuth";

import type { PlumIngestionBrandKey } from "../api/types";

const BRAND_CAPABILITY: Record<PlumIngestionBrandKey, string> = {
  rusty_taco: "rusty.plum.admin",
  dunn_brothers: "dunn.plum.admin",
};

export function usePlumIngestionBrandAccess() {
  const auth = useRequireAuth({ redirectIfNoBrand: false });
  const availableBrands = useMemo(
    () =>
      (["rusty_taco", "dunn_brothers"] as const).filter(
        (brand) =>
          auth.accessibleBrands.includes(brand) &&
          auth.capabilities.includes(BRAND_CAPABILITY[brand]),
      ),
    [auth.accessibleBrands, auth.capabilities],
  );

  return {
    checking: auth.checking,
    availableBrands,
    selectedBrand: auth.selectedBrand,
  };
}
