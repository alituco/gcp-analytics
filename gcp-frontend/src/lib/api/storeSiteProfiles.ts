import { accessFetch } from "@/src/lib/access/client";
import { withBase } from "./client";

export type StoreRatePeriod = {
  kind: "royalty" | "adFund";
  rateBps: number;
  effectiveStartDate: string;
  effectiveEndDate: string | null;
  status: "current" | "scheduled";
};

export type StoreSiteProfile = {
  storeId: number;
  storeKey: string;
  brandKey: string;
  displayName: string;
  ownerFranchiseeId: number;
  isActive: boolean;
  comp: boolean;
  address: string | null;
  areaSqft: number | null;
  realEstateType: string | null;
  serviceBarModel: string | null;
  hasDriveThrough: boolean | null;
  parkingSpotsCount: number | null;
  parkingSpotsRaw: string | null;
  hasPatio: boolean | null;
  seatsInterior: number | null;
  seatsPatio: number | null;
  notes: string | null;
  tags: string[];
  royaltyRate: number | null;
  adFundRate: number | null;
  ratePeriods: StoreRatePeriod[];
  updatedAt: string | null;
};

export type GetStoreSiteProfilesResponse = {
  brand: string;
  canEdit: boolean;
  canEditTags?: boolean;
  profiles: StoreSiteProfile[];
};

export type UpdateStoreSiteProfileBody = {
  brandKey: string;
  address: string | null;
  areaSqft: number | null;
  realEstateType: string | null;
  serviceBarModel: string | null;
  hasDriveThrough: boolean | null;
  parkingSpotsCount: number | null;
  parkingSpotsRaw: string | null;
  hasPatio: boolean | null;
  seatsInterior: number | null;
  seatsPatio: number | null;
  notes: string | null;
  tags: string[];
  royaltyRate: number | null;
  adFundRate: number | null;
  rateEffectiveDate: string | null;
};

export type UpdateStoreSiteProfileResponse = {
  ok: true;
  brand: string;
  profile: StoreSiteProfile;
};

export type UpdateStoreSiteProfileTagsBody = {
  brandKey: string;
  tags: string[];
};

export type UpdateStoreSiteProfileTagsResponse = UpdateStoreSiteProfileResponse;

async function readError(res: Response, method: string, path: string) {
  const text = await res.text().catch(() => "");
  throw new Error(
    `${method} ${path} -> ${res.status}: ${text || res.statusText}`,
  );
}

export async function getStoreSiteProfiles(
  brandKey: string,
): Promise<GetStoreSiteProfilesResponse> {
  const path = `/api/store-site-profiles?brand=${encodeURIComponent(brandKey)}`;
  const res = await accessFetch(withBase(path), {
    method: "GET",
    credentials: "include",
  });
  if (!res.ok) {
    await readError(res, "GET", path);
  }
  return (await res.json()) as GetStoreSiteProfilesResponse;
}

export async function updateStoreSiteProfile(
  storeId: number,
  body: UpdateStoreSiteProfileBody,
): Promise<UpdateStoreSiteProfileResponse> {
  const path = `/api/store-site-profiles/${encodeURIComponent(String(storeId))}`;
  const res = await accessFetch(withBase(path), {
    method: "PUT",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    await readError(res, "PUT", path);
  }
  return (await res.json()) as UpdateStoreSiteProfileResponse;
}

export async function updateStoreSiteProfileTags(
  storeId: number,
  body: UpdateStoreSiteProfileTagsBody,
): Promise<UpdateStoreSiteProfileTagsResponse> {
  const path = `/api/store-site-profiles/${encodeURIComponent(String(storeId))}/tags`;
  const res = await accessFetch(withBase(path), {
    method: "PUT",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    await readError(res, "PUT", path);
  }
  return (await res.json()) as UpdateStoreSiteProfileTagsResponse;
}
