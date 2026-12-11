import { apiGet } from "@/src/lib/api/client";

export type MooyahReportStore = {
  storeIdNum: number;
  storeKey: string;
  displayName: string;
  comp: boolean;
  included: boolean;
};

export const mooyahStoreSettingsPath = "/api/mooyah/plum/store-comp";

export function getMooyahReportStores(signal?: AbortSignal) {
  return apiGet<{ stores: MooyahReportStore[] }>(mooyahStoreSettingsPath, {
    signal,
  });
}
