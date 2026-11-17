import { fetchAccessibleBrandsForModule } from "@/src/lib/api/analyticsBrands";
import {
  getStoreSiteProfiles,
  updateStoreSiteProfile,
  updateStoreSiteProfileTags,
} from "@/src/lib/api/storeSiteProfiles";

export async function getAccessibleBrands(): Promise<string[]> {
  return fetchAccessibleBrandsForModule("store-profiles");
}

export {
  getStoreSiteProfiles,
  updateStoreSiteProfile,
  updateStoreSiteProfileTags,
};
