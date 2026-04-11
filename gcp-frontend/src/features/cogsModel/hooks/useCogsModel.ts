import { useCallback, useEffect, useMemo, useState } from "react";

import { getBrandName, setSelectedBrand } from "@/src/lib/auth/brandSelection";

import {
  createCogsCost,
  createCogsMapping,
  fetchAccessibleBrands,
  fetchCogsItemSummary,
  fetchCogsItems,
  fetchCogsMappings,
  fetchCogsReviewCandidates,
  fetchCogsStoreItems,
  fetchCogsStoreDay,
  fetchStoreOptions,
  resetCogsMappings,
  type StoreOption,
} from "../api/cogsModelApi";
import type {
  CogsItemSummary,
  CogsItemOption,
  CogsMappedReviewRow,
  CogsReviewCandidate,
  CogsStoreItemsResponse,
  CogsStoreDayResponse,
} from "../api/types";

const DEFAULT_SOURCE_SYSTEM = "plum_items_latest_v2";
const DEFAULT_SALES_SOURCE_SYSTEM = "plum_items_latest";
const DEFAULT_CATALOG_VERSION = "v2";
const DEFAULT_REVIEW_LIMIT = 5000;
const DEFAULT_MAPPING_LIST_LIMIT = 1000;

const RESET_CONFIRM_TEXT = "RESET MAPPINGS";

type CostDraft = {
  storeIdNum: string;
  cogsItemId: string;
  costCents: string;
  effectiveStart: string;
  source: string;
  notes: string;
};

function toYmdLocal(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function defaultEndDateYmd(): string {
  const year = new Date().getFullYear();
  return `${year}-02-28`;
}

function addDaysLocalYmd(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const next = new Date(y, m - 1, d, 0, 0, 0, 0);
  next.setDate(next.getDate() + deltaDays);
  return toYmdLocal(next);
}

function asPositiveInt(value: string): number | null {
  const n = Number.parseInt(value.trim(), 10);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

function sortByStoreId(a: StoreOption, b: StoreOption): number {
  return a.storeIdNum - b.storeIdNum;
}

export function useCogsModel() {
  const [brands, setBrands] = useState<string[]>([]);
  const [selectedBrandKey, setSelectedBrandKey] = useState<string>("");
  const [loadingBrands, setLoadingBrands] = useState(true);
  const [brandError, setBrandError] = useState<string | null>(null);

  const [storeOptions, setStoreOptions] = useState<StoreOption[]>([]);
  const [loadingStores, setLoadingStores] = useState(false);
  const [storesError, setStoresError] = useState<string | null>(null);

  const [selectedStoreIdNum, setSelectedStoreIdNum] = useState<number | null>(
    null,
  );
  const [startDate, setStartDate] = useState<string>(() => {
    const end = defaultEndDateYmd();
    return addDaysLocalYmd(end, -27);
  });
  const [endDate, setEndDate] = useState<string>(() => defaultEndDateYmd());
  const [sourceSystem, setSourceSystem] = useState(DEFAULT_SOURCE_SYSTEM);
  const [salesSourceSystem, setSalesSourceSystem] = useState(
    DEFAULT_SALES_SOURCE_SYSTEM,
  );
  const [catalogVersion, setCatalogVersion] = useState(DEFAULT_CATALOG_VERSION);

  const [storeDay, setStoreDay] = useState<CogsStoreDayResponse | null>(null);
  const [detailStoreIdNum, setDetailStoreIdNum] = useState<number | null>(null);
  const [storeItems, setStoreItems] = useState<CogsStoreItemsResponse | null>(
    null,
  );
  const [loadingStoreItems, setLoadingStoreItems] = useState(false);
  const [storeItemsError, setStoreItemsError] = useState<string | null>(null);

  const [cogsItems, setCogsItems] = useState<CogsItemOption[]>([]);
  const [loadingCogsItems, setLoadingCogsItems] = useState(false);
  const [cogsItemsError, setCogsItemsError] = useState<string | null>(null);
  const [itemSearch, setItemSearch] = useState("");
  const [selectedCogsItemId, setSelectedCogsItemId] = useState<number | null>(
    null,
  );

  const [reviewCandidates, setReviewCandidates] = useState<
    CogsReviewCandidate[]
  >([]);
  const [mappedRows, setMappedRows] = useState<CogsMappedReviewRow[]>([]);
  const [loadingMappedRows, setLoadingMappedRows] = useState(false);
  const [selectedItemSummary, setSelectedItemSummary] =
    useState<CogsItemSummary | null>(null);
  const [loadingSelectedItemSummary, setLoadingSelectedItemSummary] =
    useState(false);
  const [selectedItemSummaryError, setSelectedItemSummaryError] = useState<
    string | null
  >(null);

  const [loadingData, setLoadingData] = useState(false);
  const [dataError, setDataError] = useState<string | null>(null);

  const [costDraft, setCostDraft] = useState<CostDraft>(() => ({
    storeIdNum: "",
    cogsItemId: "",
    costCents: "",
    effectiveStart: endDate,
    source: "manual",
    notes: "",
  }));

  const [savingMappingDecision, setSavingMappingDecision] = useState(false);
  const [savingCost, setSavingCost] = useState(false);
  const [resettingMappings, setResettingMappings] = useState(false);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const headerBrandLabel = selectedBrandKey
    ? getBrandName(selectedBrandKey)
    : "COGS Model";

  const filteredCogsItems = useMemo(() => {
    const q = itemSearch.trim().toLowerCase();
    if (!q) return cogsItems;
    return cogsItems.filter((item) => {
      const name = item.canonicalName.toLowerCase();
      const category = (item.category ?? "").toLowerCase();
      return name.includes(q) || category.includes(q) || String(item.id) === q;
    });
  }, [cogsItems, itemSearch]);

  const selectedCogsItem = useMemo(
    () => cogsItems.find((item) => item.id === selectedCogsItemId) ?? null,
    [cogsItems, selectedCogsItemId],
  );

  const refreshData = useCallback(async () => {
    if (!selectedBrandKey) return;
    try {
      setLoadingData(true);
      setDataError(null);
      const [storeDayPayload, reviewRevenuePayload, reviewZeroPayload] =
        await Promise.all([
          fetchCogsStoreDay({
            brandKey: selectedBrandKey,
            startDate,
            endDate,
            sourceSystem,
            storeIdNum: selectedStoreIdNum,
          }),
          fetchCogsReviewCandidates({
            brandKey: selectedBrandKey,
            startDate,
            endDate,
            sourceSystem,
            salesSourceSystem,
            isZeroSales: false,
            limit: DEFAULT_REVIEW_LIMIT,
            storeIdNum: selectedStoreIdNum,
          }),
          fetchCogsReviewCandidates({
            brandKey: selectedBrandKey,
            startDate,
            endDate,
            sourceSystem,
            salesSourceSystem,
            isZeroSales: true,
            limit: DEFAULT_REVIEW_LIMIT,
            storeIdNum: selectedStoreIdNum,
          }),
        ]);

      setStoreDay(storeDayPayload);
      setReviewCandidates([
        ...reviewRevenuePayload.rows,
        ...reviewZeroPayload.rows,
      ]);
      setDetailStoreIdNum((prev) => {
        const available = storeDayPayload.byStore.map((row) => row.storeIdNum);
        if (available.length === 0) return null;
        if (selectedStoreIdNum && available.includes(selectedStoreIdNum)) {
          return selectedStoreIdNum;
        }
        if (prev && available.includes(prev)) return prev;
        return available[0];
      });
    } catch (error) {
      const detail =
        error instanceof Error ? error.message : "Failed to load COGS data";
      setDataError(detail);
    } finally {
      setLoadingData(false);
    }
  }, [
    selectedBrandKey,
    startDate,
    endDate,
    sourceSystem,
    salesSourceSystem,
    selectedStoreIdNum,
  ]);

  const refreshMappedRows = useCallback(async () => {
    if (!selectedBrandKey || !selectedCogsItemId) {
      setMappedRows([]);
      return;
    }

    try {
      setLoadingMappedRows(true);
      const payload = await fetchCogsMappings({
        brandKey: selectedBrandKey,
        startDate,
        endDate,
        sourceSystem,
        salesSourceSystem,
        limit: DEFAULT_MAPPING_LIST_LIMIT,
        status: "approved",
        cogsItemId: selectedCogsItemId,
        storeIdNum: selectedStoreIdNum,
      });
      setMappedRows(payload.rows);
    } catch (error) {
      const detail =
        error instanceof Error
          ? error.message
          : "Failed to load mapped review rows";
      setActionError(detail);
    } finally {
      setLoadingMappedRows(false);
    }
  }, [
    selectedBrandKey,
    selectedCogsItemId,
    startDate,
    endDate,
    sourceSystem,
    salesSourceSystem,
    selectedStoreIdNum,
  ]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        setLoadingBrands(true);
        setBrandError(null);
        const accessible = await fetchAccessibleBrands();
        if (cancelled) return;

        setBrands(accessible);
        if (accessible.length === 0) {
          setSelectedBrandKey("");
          return;
        }

        const initial = accessible.includes("rusty_taco")
          ? "rusty_taco"
          : accessible[0];
        setSelectedBrandKey(initial);
        setSelectedBrand(initial);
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
  }, []);

  useEffect(() => {
    if (!selectedBrandKey) {
      setStoreOptions([]);
      setSelectedStoreIdNum(null);
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        setLoadingStores(true);
        setStoresError(null);
        const stores = await fetchStoreOptions(selectedBrandKey);
        if (cancelled) return;
        const sorted = [...stores].sort(sortByStoreId);
        setStoreOptions(sorted);
        setSelectedStoreIdNum((prev) => {
          if (prev && sorted.some((s) => s.storeIdNum === prev)) return prev;
          return null;
        });
      } catch (error) {
        if (cancelled) return;
        const detail =
          error instanceof Error ? error.message : "Failed to load stores";
        setStoresError(detail);
      } finally {
        if (!cancelled) setLoadingStores(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [selectedBrandKey]);

  useEffect(() => {
    if (!selectedBrandKey) {
      setCogsItems([]);
      setSelectedCogsItemId(null);
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        setLoadingCogsItems(true);
        setCogsItemsError(null);
        const payload = await fetchCogsItems({
          brandKey: selectedBrandKey,
          limit: 2000,
          sourceSystem,
          catalogVersion,
        });
        if (cancelled) return;
        setCogsItems(payload.rows);
        setSelectedCogsItemId((prev) => {
          if (prev && payload.rows.some((row) => row.id === prev)) return prev;
          return payload.rows[0]?.id ?? null;
        });
      } catch (error) {
        if (cancelled) return;
        const detail =
          error instanceof Error ? error.message : "Failed to load COGS items";
        setCogsItemsError(detail);
      } finally {
        if (!cancelled) setLoadingCogsItems(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [selectedBrandKey, sourceSystem, catalogVersion]);

  useEffect(() => {
    void refreshData();
  }, [refreshData]);

  const refreshStoreItems = useCallback(async () => {
    if (!selectedBrandKey || !detailStoreIdNum) {
      setStoreItems(null);
      setStoreItemsError(null);
      return;
    }

    try {
      setLoadingStoreItems(true);
      setStoreItemsError(null);
      const payload = await fetchCogsStoreItems({
        brandKey: selectedBrandKey,
        startDate,
        endDate,
        sourceSystem,
        salesSourceSystem,
        storeIdNum: detailStoreIdNum,
      });
      setStoreItems(payload);
    } catch (error) {
      const detail =
        error instanceof Error
          ? error.message
          : "Failed to load item-level COGS details";
      setStoreItemsError(detail);
    } finally {
      setLoadingStoreItems(false);
    }
  }, [
    detailStoreIdNum,
    endDate,
    selectedBrandKey,
    sourceSystem,
    salesSourceSystem,
    startDate,
  ]);

  useEffect(() => {
    void refreshStoreItems();
  }, [refreshStoreItems]);

  useEffect(() => {
    void refreshMappedRows();
  }, [refreshMappedRows]);

  const refreshSelectedItemSummary = useCallback(async () => {
    if (!selectedBrandKey || !selectedCogsItemId) {
      setSelectedItemSummary(null);
      setSelectedItemSummaryError(null);
      return;
    }

    try {
      setLoadingSelectedItemSummary(true);
      setSelectedItemSummaryError(null);
      const payload = await fetchCogsItemSummary({
        brandKey: selectedBrandKey,
        startDate,
        endDate,
        sourceSystem,
        salesSourceSystem,
        cogsItemId: selectedCogsItemId,
        storeIdNum: selectedStoreIdNum,
      });
      setSelectedItemSummary(payload.summary);
    } catch (error) {
      const detail =
        error instanceof Error
          ? error.message
          : "Failed to load selected item summary";
      setSelectedItemSummaryError(detail);
    } finally {
      setLoadingSelectedItemSummary(false);
    }
  }, [
    selectedBrandKey,
    selectedCogsItemId,
    startDate,
    endDate,
    sourceSystem,
    salesSourceSystem,
    selectedStoreIdNum,
  ]);

  useEffect(() => {
    void refreshSelectedItemSummary();
  }, [refreshSelectedItemSummary]);

  const selectedStoreLabel = useMemo(() => {
    if (!selectedStoreIdNum) return "All accessible stores";
    return (
      storeOptions.find((s) => s.storeIdNum === selectedStoreIdNum)?.label ??
      `Store #${selectedStoreIdNum}`
    );
  }, [selectedStoreIdNum, storeOptions]);

  const onSelectStoreForItems = useCallback((storeIdNum: number) => {
    setDetailStoreIdNum(storeIdNum);
  }, []);

  const onApproveCandidate = useCallback(
    async (row: CogsReviewCandidate) => {
      if (!selectedBrandKey) return;
      if (!selectedCogsItemId) {
        setActionError("Select a recipe menu item before approving mappings.");
        return;
      }

      try {
        setSavingMappingDecision(true);
        setActionError(null);
        setActionMessage(null);

        await createCogsMapping({
          brandKey: selectedBrandKey,
          payload: {
            sourceSystem,
            itemId: row.itemId,
            buttonName: row.buttonNameNorm,
            cogsItemId: selectedCogsItemId,
            status: "approved",
            firstSeenDate: row.firstSeenDate,
            lastSeenDate: row.lastSeenDate,
          },
        });

        setActionMessage(
          `Approved ${row.buttonNameNorm} (${row.itemId}) -> COGS #${selectedCogsItemId}.`,
        );
        await Promise.all([refreshData(), refreshMappedRows()]);
      } catch (error) {
        const detail =
          error instanceof Error ? error.message : "Failed to approve mapping";
        setActionError(detail);
      } finally {
        setSavingMappingDecision(false);
      }
    },
    [
      refreshData,
      refreshMappedRows,
      selectedBrandKey,
      selectedCogsItemId,
      sourceSystem,
    ],
  );

  const onRejectCandidate = useCallback(
    async (row: CogsReviewCandidate) => {
      if (!selectedBrandKey) return;
      try {
        setSavingMappingDecision(true);
        setActionError(null);
        setActionMessage(null);

        await createCogsMapping({
          brandKey: selectedBrandKey,
          payload: {
            sourceSystem,
            itemId: row.itemId,
            buttonName: row.buttonNameNorm,
            status: "rejected",
            firstSeenDate: row.firstSeenDate,
            lastSeenDate: row.lastSeenDate,
          },
        });

        setActionMessage(`Rejected ${row.buttonNameNorm} (${row.itemId}).`);
        await Promise.all([refreshData(), refreshMappedRows()]);
      } catch (error) {
        const detail =
          error instanceof Error ? error.message : "Failed to reject mapping";
        setActionError(detail);
      } finally {
        setSavingMappingDecision(false);
      }
    },
    [refreshData, refreshMappedRows, selectedBrandKey, sourceSystem],
  );

  const onDisapproveMapping = useCallback(
    async (row: CogsMappedReviewRow) => {
      if (!selectedBrandKey) return;
      try {
        setSavingMappingDecision(true);
        setActionError(null);
        setActionMessage(null);

        await createCogsMapping({
          brandKey: selectedBrandKey,
          payload: {
            sourceSystem,
            itemId: row.itemId ?? undefined,
            buttonName: row.buttonName,
            // Disapprove should move this back to the candidate queue.
            status: "unmapped",
          },
        });

        setActionMessage(
          `Removed ${row.buttonNameNorm} (${row.itemId ?? "no item id"}) from current mappings.`,
        );
        await Promise.all([refreshData(), refreshMappedRows()]);
      } catch (error) {
        const detail =
          error instanceof Error
            ? error.message
            : "Failed to disapprove mapping";
        setActionError(detail);
      } finally {
        setSavingMappingDecision(false);
      }
    },
    [refreshData, refreshMappedRows, selectedBrandKey, sourceSystem],
  );

  const onResetMappings = useCallback(async () => {
    if (!selectedBrandKey) return;
    try {
      setResettingMappings(true);
      setActionError(null);
      setActionMessage(null);

      const result = await resetCogsMappings({
        brandKey: selectedBrandKey,
        sourceSystem,
      });

      setActionMessage(
        `Reset complete: removed ${result.deletedMappings} mappings and ${result.deletedCogsFactRows} COGS fact rows.`,
      );

      await Promise.all([
        refreshData(),
        refreshMappedRows(),
        refreshStoreItems(),
      ]);
    } catch (error) {
      const detail =
        error instanceof Error ? error.message : "Failed to reset mappings";
      setActionError(detail);
    } finally {
      setResettingMappings(false);
    }
  }, [
    refreshData,
    refreshMappedRows,
    refreshStoreItems,
    selectedBrandKey,
    sourceSystem,
  ]);

  const onSaveCost = useCallback(async () => {
    if (!selectedBrandKey) return;
    try {
      setSavingCost(true);
      setActionError(null);
      setActionMessage(null);

      const cogsItemId = asPositiveInt(costDraft.cogsItemId);
      const costCents = asPositiveInt(costDraft.costCents);
      if (!cogsItemId || !costCents || !costDraft.effectiveStart) {
        throw new Error(
          "Cost form requires cogsItemId, costCents, effectiveStart",
        );
      }

      await createCogsCost({
        brandKey: selectedBrandKey,
        payload: {
          cogsItemId,
          costCents,
          effectiveStart: costDraft.effectiveStart,
          storeIdNum: asPositiveInt(costDraft.storeIdNum) ?? undefined,
          source: costDraft.source.trim() || undefined,
          notes: costDraft.notes.trim() || undefined,
        },
      });

      setActionMessage(
        "Cost version saved. Re-run fact rebuild to apply updates.",
      );
      await refreshData();
    } catch (error) {
      const detail =
        error instanceof Error ? error.message : "Failed to save cost";
      setActionError(detail);
    } finally {
      setSavingCost(false);
    }
  }, [costDraft, refreshData, selectedBrandKey]);

  const onSelectBrand = useCallback((brandKey: string) => {
    setSelectedBrandKey(brandKey);
    setSelectedBrand(brandKey);
  }, []);

  return {
    brands,
    selectedBrandKey,
    loadingBrands,
    brandError,
    headerBrandLabel,
    storeOptions,
    selectedStoreIdNum,
    selectedStoreLabel,
    loadingStores,
    storesError,
    startDate,
    endDate,
    sourceSystem,
    salesSourceSystem,
    catalogVersion,
    storeDay,
    detailStoreIdNum,
    storeItems,
    loadingStoreItems,
    storeItemsError,
    cogsItems,
    filteredCogsItems,
    loadingCogsItems,
    cogsItemsError,
    itemSearch,
    selectedCogsItem,
    selectedCogsItemId,
    reviewCandidates,
    mappedRows,
    loadingMappedRows,
    selectedItemSummary,
    loadingSelectedItemSummary,
    selectedItemSummaryError,
    loadingData,
    dataError,
    costDraft,
    savingMappingDecision,
    savingCost,
    resettingMappings,
    actionMessage,
    actionError,
    resetConfirmText: RESET_CONFIRM_TEXT,
    setStartDate,
    setEndDate,
    setSourceSystem,
    setSalesSourceSystem,
    setCatalogVersion,
    setSelectedStoreIdNum,
    setCostDraft,
    setItemSearch,
    setSelectedCogsItemId,
    onSelectBrand,
    refreshData,
    refreshMappedRows,
    refreshSelectedItemSummary,
    onSelectStoreForItems,
    onApproveCandidate,
    onRejectCandidate,
    onDisapproveMapping,
    onResetMappings,
    onSaveCost,
  };
}
