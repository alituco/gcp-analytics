import { useCallback, useEffect, useMemo, useState } from "react";

import {
  getBrandName,
  getSelectedBrand,
  setSelectedBrand,
} from "@/src/lib/auth/brandSelection";

import {
  getAccessibleBrands,
  getStoreSiteProfiles,
  updateStoreSiteProfile,
  updateStoreSiteProfileTags,
} from "../api/storeProfilesApi";
import type {
  StoreSiteProfile,
  UpdateStoreSiteProfileBody,
} from "../api/types";
import { resolveStoreProfileSaveMode } from "../storeProfileSaveMode";

export type StoreProfileDraft = {
  address: string;
  areaSqft: string;
  realEstateType: string;
  serviceBarModel: string;
  hasDriveThrough: "" | "true" | "false";
  parkingSpotsCount: string;
  parkingSpotsRaw: string;
  hasPatio: "" | "true" | "false";
  seatsInterior: string;
  seatsPatio: string;
  notes: string;
  tags: string[];
  royaltyRate: string; // stored as %, e.g. "5.0" means 5%
  adFundRate: string;
  rateEffectiveDate: string;
};

function todayYmd(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

const EMPTY_DRAFT: StoreProfileDraft = {
  address: "",
  areaSqft: "",
  realEstateType: "",
  serviceBarModel: "",
  hasDriveThrough: "",
  parkingSpotsCount: "",
  parkingSpotsRaw: "",
  hasPatio: "",
  seatsInterior: "",
  seatsPatio: "",
  notes: "",
  tags: [],
  royaltyRate: "",
  adFundRate: "",
  rateEffectiveDate: todayYmd(),
};

const REAL_ESTATE_OPTIONS = [
  "End Cap",
  "Freestanding",
  "In-Line",
  "Interior Gas Station",
  "Airport",
  "Football Stadium",
];

const SERVICE_BAR_OPTIONS = [
  "Counter Service",
  "Full Bar",
  "No Alcohol",
  "Small Bar 6 Seats",
];

function profileToDraft(profile: StoreSiteProfile | null): StoreProfileDraft {
  if (!profile) return { ...EMPTY_DRAFT };
  return {
    address: profile.address ?? "",
    areaSqft: profile.areaSqft?.toString() ?? "",
    realEstateType: profile.realEstateType ?? "",
    serviceBarModel: profile.serviceBarModel ?? "",
    hasDriveThrough:
      profile.hasDriveThrough === null
        ? ""
        : profile.hasDriveThrough
          ? "true"
          : "false",
    parkingSpotsCount: profile.parkingSpotsCount?.toString() ?? "",
    parkingSpotsRaw: profile.parkingSpotsRaw ?? "",
    hasPatio:
      profile.hasPatio === null ? "" : profile.hasPatio ? "true" : "false",
    seatsInterior: profile.seatsInterior?.toString() ?? "",
    seatsPatio: profile.seatsPatio?.toString() ?? "",
    notes: profile.notes ?? "",
    tags: profile.tags ?? [],
    royaltyRate:
      profile.royaltyRate !== null
        ? (profile.royaltyRate * 100).toFixed(2)
        : "",
    adFundRate:
      profile.adFundRate !== null ? (profile.adFundRate * 100).toFixed(2) : "",
    rateEffectiveDate: todayYmd(),
  };
}

function normalizeInt(input: string): number | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) {
    return null;
  }
  return n;
}

function normalizeText(input: string): string | null {
  const trimmed = input.trim();
  return trimmed ? trimmed : null;
}

function normalizeRate(input: string): number | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0 || n > 50) return null;
  return Math.round((n / 100) * 100000) / 100000; // convert % to decimal
}

function normalizeDate(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  const parsed = new Date(`${trimmed}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return null;
  if (parsed.toISOString().slice(0, 10) !== trimmed) return null;
  return trimmed;
}

function normalizeBool(
  input: StoreProfileDraft["hasPatio"] | StoreProfileDraft["hasDriveThrough"],
): boolean | null {
  if (input === "true") return true;
  if (input === "false") return false;
  return null;
}

function draftToBody(
  draft: StoreProfileDraft,
  brandKey: string,
): UpdateStoreSiteProfileBody {
  return {
    brandKey,
    address: normalizeText(draft.address),
    areaSqft: normalizeInt(draft.areaSqft),
    realEstateType: normalizeText(draft.realEstateType),
    serviceBarModel: normalizeText(draft.serviceBarModel),
    hasDriveThrough: normalizeBool(draft.hasDriveThrough),
    parkingSpotsCount: normalizeInt(draft.parkingSpotsCount),
    parkingSpotsRaw: normalizeText(draft.parkingSpotsRaw),
    hasPatio: normalizeBool(draft.hasPatio),
    seatsInterior: normalizeInt(draft.seatsInterior),
    seatsPatio: normalizeInt(draft.seatsPatio),
    notes: normalizeText(draft.notes),
    tags: draft.tags.map((t) => t.trim()).filter(Boolean),
    royaltyRate: normalizeRate(draft.royaltyRate),
    adFundRate: normalizeRate(draft.adFundRate),
    rateEffectiveDate: normalizeDate(draft.rateEffectiveDate) ?? todayYmd(),
  };
}

function normalizedTags(tags: string[]): string[] {
  return tags.map((tag) => tag.trim()).filter(Boolean);
}

function sortedUniqueOptions(values: string[], current: string): string[] {
  const merged = current ? [...values, current] : [...values];
  return Array.from(new Set(merged)).sort((a, b) => a.localeCompare(b));
}

export function hasProfileData(profile: StoreSiteProfile): boolean {
  return Boolean(
    profile.address ||
    profile.areaSqft !== null ||
    profile.realEstateType ||
    profile.serviceBarModel ||
    profile.hasDriveThrough !== null ||
    profile.parkingSpotsCount !== null ||
    profile.parkingSpotsRaw ||
    profile.hasPatio !== null ||
    profile.seatsInterior !== null ||
    profile.seatsPatio !== null ||
    profile.notes ||
    (profile.tags && profile.tags.length > 0) ||
    profile.royaltyRate !== null ||
    profile.adFundRate !== null,
  );
}

function sortProfiles(a: StoreSiteProfile, b: StoreSiteProfile): number {
  const aNum = Number(a.storeKey);
  const bNum = Number(b.storeKey);
  const aNumeric = Number.isFinite(aNum);
  const bNumeric = Number.isFinite(bNum);
  if (aNumeric && bNumeric) return aNum - bNum;
  if (aNumeric) return -1;
  if (bNumeric) return 1;
  return a.displayName.localeCompare(b.displayName);
}

export function useStoreProfiles() {
  const [brands, setBrands] = useState<string[]>([]);
  const [selectedBrandKey, setSelectedBrandKey] = useState<string>("");
  const [loadingBrands, setLoadingBrands] = useState(true);
  const [brandError, setBrandError] = useState<string | null>(null);

  const [profiles, setProfiles] = useState<StoreSiteProfile[]>([]);
  const [loadingProfiles, setLoadingProfiles] = useState(false);
  const [profilesError, setProfilesError] = useState<string | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [canEditTags, setCanEditTags] = useState(false);

  const [query, setQuery] = useState("");
  const [selectedStoreId, setSelectedStoreId] = useState<number | null>(null);

  const [draft, setDraft] = useState<StoreProfileDraft>(EMPTY_DRAFT);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const selectBrand = useCallback((nextBrandKey: string) => {
    setSelectedBrandKey(nextBrandKey);
    if (nextBrandKey) {
      setSelectedBrand(nextBrandKey);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        setLoadingBrands(true);
        setBrandError(null);
        const accessible = await getAccessibleBrands();
        if (cancelled) return;

        setBrands(accessible);
        if (accessible.length === 0) {
          setSelectedBrandKey("");
          return;
        }

        const saved = getSelectedBrand();
        const initial =
          saved && accessible.includes(saved)
            ? saved
            : accessible.includes("rusty_taco")
              ? "rusty_taco"
              : accessible[0];
        selectBrand(initial);
      } catch (error) {
        if (cancelled) return;
        const detail =
          error instanceof Error ? error.message : "Failed to load brands";
        setBrandError(detail);
      } finally {
        if (!cancelled) setLoadingBrands(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [selectBrand]);

  useEffect(() => {
    if (!selectedBrandKey) {
      setProfiles([]);
      setSelectedStoreId(null);
      setCanEdit(false);
      setCanEditTags(false);
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        setLoadingProfiles(true);
        setProfilesError(null);
        setSaveMessage(null);
        const payload = await getStoreSiteProfiles(selectedBrandKey);
        if (cancelled) return;

        const sorted = [...payload.profiles].sort(sortProfiles);
        setProfiles(sorted);
        setCanEdit(Boolean(payload.canEdit));
        setCanEditTags(Boolean(payload.canEditTags ?? payload.canEdit));
        setSelectedStoreId((prev) => {
          if (prev && sorted.some((p) => p.storeId === prev)) return prev;
          return sorted[0]?.storeId ?? null;
        });
      } catch (error) {
        if (cancelled) return;
        const detail =
          error instanceof Error ? error.message : "Failed to load store data";
        setProfilesError(detail);
      } finally {
        if (!cancelled) setLoadingProfiles(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [selectedBrandKey]);

  const filteredProfiles = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return profiles;
    return profiles.filter((p) =>
      [p.displayName, p.storeKey, p.address ?? "", p.realEstateType ?? ""]
        .join(" ")
        .toLowerCase()
        .includes(q),
    );
  }, [profiles, query]);

  useEffect(() => {
    if (filteredProfiles.length === 0) {
      setSelectedStoreId(null);
      return;
    }
    setSelectedStoreId((prev) => {
      if (prev && filteredProfiles.some((p) => p.storeId === prev)) return prev;
      return filteredProfiles[0].storeId;
    });
  }, [filteredProfiles]);

  const selectedProfile = useMemo(
    () => profiles.find((p) => p.storeId === selectedStoreId) ?? null,
    [profiles, selectedStoreId],
  );

  useEffect(() => {
    setDraft(profileToDraft(selectedProfile));
    setSaveError(null);
    setSaveMessage(null);
  }, [selectedProfile]);

  const { profileDirty, tagsDirty } = useMemo(() => {
    if (!selectedProfile) {
      return { profileDirty: false, tagsDirty: false };
    }
    const initialBody = draftToBody(
      profileToDraft(selectedProfile),
      selectedBrandKey,
    );
    const currentBody = draftToBody(draft, selectedBrandKey);

    return {
      profileDirty:
        JSON.stringify({ ...initialBody, tags: [] }) !==
        JSON.stringify({ ...currentBody, tags: [] }),
      tagsDirty:
        JSON.stringify(normalizedTags(initialBody.tags)) !==
        JSON.stringify(normalizedTags(currentBody.tags)),
    };
  }, [draft, selectedBrandKey, selectedProfile]);

  const saveMode = resolveStoreProfileSaveMode({
    canEditProfile: canEdit,
    canEditTags,
    profileDirty,
    tagsDirty,
  });
  const dirty = profileDirty || tagsDirty;
  const canSave = saveMode !== null;

  const headerBrandLabel = selectedBrandKey
    ? getBrandName(selectedBrandKey)
    : "Store Profiles";

  const estateOptions = sortedUniqueOptions(
    REAL_ESTATE_OPTIONS,
    draft.realEstateType,
  );
  const serviceOptions = sortedUniqueOptions(
    SERVICE_BAR_OPTIONS,
    draft.serviceBarModel,
  );

  // All unique tags across every profile — used for autocomplete suggestions
  const allExistingTags = useMemo(() => {
    const seen = new Set<string>();
    for (const profile of profiles) {
      for (const tag of profile.tags ?? []) {
        if (tag) seen.add(tag);
      }
    }
    return Array.from(seen).sort((a, b) => a.localeCompare(b));
  }, [profiles]);

  const onSave = useCallback(async () => {
    if (!selectedProfile || !selectedBrandKey || !saveMode) return;
    try {
      setSaving(true);
      setSaveError(null);
      setSaveMessage(null);
      const response =
        saveMode === "profile"
          ? await updateStoreSiteProfile(
              selectedProfile.storeId,
              draftToBody(draft, selectedBrandKey),
            )
          : await updateStoreSiteProfileTags(selectedProfile.storeId, {
              brandKey: selectedBrandKey,
              tags: normalizedTags(draft.tags),
            });
      setProfiles((prev) =>
        prev.map((p) =>
          p.storeId === response.profile.storeId ? response.profile : p,
        ),
      );
      setSaveMessage(`Saved ${response.profile.displayName}`);
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Save failed";
      setSaveError(detail);
    } finally {
      setSaving(false);
    }
  }, [draft, saveMode, selectedBrandKey, selectedProfile]);

  const onReset = useCallback(() => {
    setDraft(profileToDraft(selectedProfile));
    setSaveError(null);
    setSaveMessage(null);
  }, [selectedProfile]);

  return {
    brands,
    selectedBrandKey,
    loadingBrands,
    brandError,
    profiles,
    loadingProfiles,
    profilesError,
    canEdit,
    canEditTags,
    query,
    selectedStoreId,
    draft,
    saving,
    saveMessage,
    saveError,
    filteredProfiles,
    selectedProfile,
    dirty,
    profileDirty,
    tagsDirty,
    canSave,
    headerBrandLabel,
    estateOptions,
    serviceOptions,
    allExistingTags,
    setQuery,
    setSelectedStoreId,
    setDraft,
    selectBrand,
    onSave,
    onReset,
  };
}
