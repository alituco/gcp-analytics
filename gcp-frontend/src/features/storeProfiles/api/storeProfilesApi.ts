import { accessFetch } from "@/src/lib/access/client";
import { withBase } from "@/src/lib/api/client";
import {
  getStoreSiteProfiles,
  updateStoreSiteProfile,
  updateStoreSiteProfileTags,
} from "@/src/lib/api/storeSiteProfiles";

import type { GetAccessibleBrandsResponse } from "./types";

async function readError(res: Response, method: string, path: string) {
  const text = await res.text().catch(() => "");
  throw new Error(
    `${method} ${path} -> ${res.status}: ${text || res.statusText}`,
  );
}

export async function getAccessibleBrands(): Promise<string[]> {
  const path = "/api/auth/brands";
  const res = await accessFetch(withBase(path), {
    method: "GET",
    credentials: "include",
  });

  if (!res.ok) {
    await readError(res, "GET", path);
  }

  const data = (await res.json()) as GetAccessibleBrandsResponse;
  return (data.brands ?? []).filter(Boolean);
}

export {
  getStoreSiteProfiles,
  updateStoreSiteProfile,
  updateStoreSiteProfileTags,
};
