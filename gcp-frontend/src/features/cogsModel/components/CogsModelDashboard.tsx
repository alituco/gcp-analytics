import React, {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  Alert,
  Badge,
  Button,
  Card,
  Col,
  Form,
  Modal,
  Row,
  Spinner,
  Table,
} from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";
import { getBrandName } from "@/src/lib/auth/brandSelection";

import {
  createCogsAttributionExclusion,
  createCogsComboParent,
  deleteCogsAttributionExclusion,
  deleteCogsComboParent,
  fetchCogsAttributionExclusions,
  fetchCogsComboParents,
  fetchCogsMappingNotes,
  fetchCogsMappingReceiptExamples,
  fetchCogsReceiptDetails,
  saveCogsMappingNote,
} from "../api/cogsModelApi";
import type {
  CogsAttributionExclusion,
  CogsComboParent,
  CogsMappingReceiptExample,
  CogsReceiptDetail,
  CogsStoreItemRow,
} from "../api/types";
import {
  getCogsBrandDisabledMessage,
  isCogsBrandEnabled,
} from "../cogsBrandSupport";
import { useCogsModel } from "../hooks/useCogsModel";

function formatCurrencyCents(value: number): string {
  return (value / 100).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatPercent(value: number | null): string {
  if (value === null || value === undefined) return "N/A";
  return `${value.toFixed(2)}%`;
}

function formatCurrencyFromCentsDecimal(value: number | null): string {
  if (value === null || value === undefined) return "N/A";
  return (value / 100).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatAveragePrice(
  totalNetSalesCents: number,
  totalQty: number,
): string {
  if (!Number.isFinite(totalQty) || totalQty <= 0) return "N/A";
  return formatCurrencyCents(totalNetSalesCents / totalQty);
}

function computeAverageCents(
  totalNetSalesCents: number,
  totalQty: number,
): number | null {
  if (!Number.isFinite(totalQty) || totalQty <= 0) return null;
  return totalNetSalesCents / totalQty;
}

type ItemSortKey =
  | "cogsItemName"
  | "cogsItemCategory"
  | "qtySold"
  | "salesCents"
  | "cogsCents"
  | "foodCostPct"
  | "avgSalesCents"
  | "avgCostCents"
  | "grossMarginCents"
  | "grossMarginPct";

const ITEM_SORT_DEFAULT_DIRECTION: Record<ItemSortKey, "asc" | "desc"> = {
  cogsItemName: "asc",
  cogsItemCategory: "asc",
  qtySold: "desc",
  salesCents: "desc",
  cogsCents: "desc",
  foodCostPct: "desc",
  avgSalesCents: "desc",
  avgCostCents: "desc",
  grossMarginCents: "desc",
  grossMarginPct: "desc",
};
const RECEIPT_PAGE_SIZE = 3;

type CandidateSortKey =
  | "default"
  | "qtySold"
  | "avgRawCents"
  | "avgAttributedCents";
type CandidateMetricSortKey = Exclude<CandidateSortKey, "default">;
type AttributionListMode = "exclusions" | "comboParents";

function compareNullableNumber(a: number | null, b: number | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a - b;
}

function sortIndicator(
  activeKey: ItemSortKey,
  activeDirection: "asc" | "desc",
  key: ItemSortKey,
): string {
  if (activeKey !== key) return "";
  return activeDirection === "asc" ? " ↑" : " ↓";
}

type ReceiptTarget = {
  key: string;
  itemId: string | null;
  buttonNameNorm: string;
};

function mappingPairKey(
  itemId: string | null | undefined,
  buttonNameNorm: string,
): string {
  return `${String(itemId ?? "").trim()}::${buttonNameNorm.trim().toLowerCase()}`;
}

export default function CogsModelDashboard() {
  const {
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
    storeDay,
    detailStoreIdNum,
    storeItems,
    loadingStoreItems,
    storeItemsError,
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
    actionMessage,
    actionError,
    setStartDate,
    setEndDate,
    setSelectedStoreIdNum,
    setCostDraft,
    setItemSearch,
    setSelectedCogsItemId,
    onSelectBrand,
    refreshData,
    onSelectStoreForItems,
    onApproveCandidate,
    onRejectCandidate,
    onDisapproveMapping,
    onSaveCost,
  } = useCogsModel();

  const [itemSortKey, setItemSortKey] = useState<ItemSortKey>("salesCents");
  const [itemSortDirection, setItemSortDirection] = useState<"asc" | "desc">(
    "desc",
  );
  const [reviewTab, setReviewTab] = useState<"revenue" | "zero">("revenue");
  const [candidateSearch, setCandidateSearch] = useState("");
  const [candidateSortKey, setCandidateSortKey] =
    useState<CandidateSortKey>("default");
  const [candidateSortDirection, setCandidateSortDirection] = useState<
    "asc" | "desc"
  >("desc");
  const [showReceiptModal, setShowReceiptModal] = useState(false);
  const [receiptTargetRow, setReceiptTargetRow] =
    useState<ReceiptTarget | null>(null);
  const [receiptExamples, setReceiptExamples] = useState<
    CogsMappingReceiptExample[]
  >([]);
  const [loadingReceiptExamples, setLoadingReceiptExamples] = useState(false);
  const [receiptExamplesError, setReceiptExamplesError] = useState<
    string | null
  >(null);
  const [receiptExamplesHasMore, setReceiptExamplesHasMore] = useState(false);
  const [loadingMoreReceiptExamples, setLoadingMoreReceiptExamples] =
    useState(false);
  const [selectedReceiptExample, setSelectedReceiptExample] =
    useState<CogsMappingReceiptExample | null>(null);
  const [receiptDetail, setReceiptDetail] = useState<CogsReceiptDetail | null>(
    null,
  );
  const [loadingReceiptDetail, setLoadingReceiptDetail] = useState(false);
  const [receiptDetailError, setReceiptDetailError] = useState<string | null>(
    null,
  );
  const [mappingNotesByPair, setMappingNotesByPair] = useState<
    Record<string, string>
  >({});
  const [mappingNoteDraftsByPair, setMappingNoteDraftsByPair] = useState<
    Record<string, string>
  >({});
  const [loadingMappingNotes, setLoadingMappingNotes] = useState(false);
  const [savingNotePairKey, setSavingNotePairKey] = useState<string | null>(
    null,
  );
  const [mappingNotesError, setMappingNotesError] = useState<string | null>(
    null,
  );
  const [attributionExclusions, setAttributionExclusions] = useState<
    CogsAttributionExclusion[]
  >([]);
  const [loadingAttributionExclusions, setLoadingAttributionExclusions] =
    useState(false);
  const [savingAttributionExclusion, setSavingAttributionExclusion] =
    useState(false);
  const [deletingAttributionExclusionKey, setDeletingAttributionExclusionKey] =
    useState<string | null>(null);
  const [attributionExclusionError, setAttributionExclusionError] = useState<
    string | null
  >(null);
  const [attributionExclusionMessage, setAttributionExclusionMessage] =
    useState<string | null>(null);
  const [comboParents, setComboParents] = useState<CogsComboParent[]>([]);
  const [loadingComboParents, setLoadingComboParents] = useState(false);
  const [savingComboParent, setSavingComboParent] = useState(false);
  const [deletingComboParentKey, setDeletingComboParentKey] = useState<
    string | null
  >(null);
  const [comboParentError, setComboParentError] = useState<string | null>(null);
  const [comboParentMessage, setComboParentMessage] = useState<string | null>(
    null,
  );
  const [attributionListMode, setAttributionListMode] =
    useState<AttributionListMode>("exclusions");
  const [showAttributionExclusions, setShowAttributionExclusions] =
    useState(true);
  const [attributionExclusionDraft, setAttributionExclusionDraft] = useState<{
    itemId: string;
    buttonName: string;
    reason: string;
  }>({
    itemId: "",
    buttonName: "",
    reason: "",
  });
  const showBrandSelect =
    brands.length > 1 || brands.some((brand) => !isCogsBrandEnabled(brand));

  const sortedStoreItemRows = useMemo(() => {
    const rows = [...(storeItems?.rows ?? [])];
    rows.sort((a, b) => {
      let comparison = 0;

      switch (itemSortKey) {
        case "cogsItemName":
          comparison = a.cogsItemName.localeCompare(b.cogsItemName);
          break;
        case "cogsItemCategory":
          comparison = (a.cogsItemCategory ?? "").localeCompare(
            b.cogsItemCategory ?? "",
          );
          break;
        case "qtySold":
          comparison = a.qtySold - b.qtySold;
          break;
        case "salesCents":
          comparison = a.salesCents - b.salesCents;
          break;
        case "cogsCents":
          comparison = a.cogsCents - b.cogsCents;
          break;
        case "foodCostPct":
          comparison = compareNullableNumber(a.foodCostPct, b.foodCostPct);
          break;
        case "avgSalesCents":
          comparison = compareNullableNumber(a.avgSalesCents, b.avgSalesCents);
          break;
        case "avgCostCents":
          comparison = compareNullableNumber(a.avgCostCents, b.avgCostCents);
          break;
        case "grossMarginCents":
          comparison = a.grossMarginCents - b.grossMarginCents;
          break;
        case "grossMarginPct":
          comparison = compareNullableNumber(
            a.grossMarginPct,
            b.grossMarginPct,
          );
          break;
      }

      if (comparison === 0) {
        comparison = a.cogsItemName.localeCompare(b.cogsItemName);
      }

      return itemSortDirection === "asc" ? comparison : comparison * -1;
    });

    return rows;
  }, [itemSortDirection, itemSortKey, storeItems?.rows]);

  const reviewBuckets = useMemo(() => {
    const revenue = reviewCandidates.filter((row) => !row.isZeroSales);
    const zero = reviewCandidates.filter((row) => row.isZeroSales);
    return { revenue, zero };
  }, [reviewCandidates]);

  const activeReviewRows =
    reviewTab === "revenue" ? reviewBuckets.revenue : reviewBuckets.zero;

  const prioritizedActiveReviewRows = useMemo(() => {
    if (activeReviewRows.length <= 1 || mappedRows.length === 0) {
      return activeReviewRows;
    }

    const mappedPairKeys = new Set<string>();
    const mappedButtonOnlyKeys = new Set<string>();

    for (const row of mappedRows) {
      mappedButtonOnlyKeys.add(row.buttonNameNorm);
      if (row.itemId) {
        mappedPairKeys.add(`${row.itemId}::${row.buttonNameNorm}`);
      }
    }

    return activeReviewRows
      .map((row, index) => {
        const isCurrentMapping =
          mappedPairKeys.has(`${row.itemId}::${row.buttonNameNorm}`) ||
          mappedButtonOnlyKeys.has(row.buttonNameNorm);

        return { row, index, isCurrentMapping };
      })
      .sort((a, b) => {
        if (a.isCurrentMapping !== b.isCurrentMapping) {
          return a.isCurrentMapping ? -1 : 1;
        }
        return a.index - b.index;
      })
      .map((entry) => entry.row);
  }, [activeReviewRows, mappedRows]);

  const searchedActiveReviewRows = useMemo(() => {
    const q = candidateSearch.trim().toLowerCase();
    if (!q) return prioritizedActiveReviewRows;

    return prioritizedActiveReviewRows.filter((row) => {
      return (
        row.buttonNameNorm.toLowerCase().includes(q) ||
        row.itemId.toLowerCase().includes(q)
      );
    });
  }, [candidateSearch, prioritizedActiveReviewRows]);

  const sortedActiveReviewRows = useMemo(() => {
    if (candidateSortKey === "default") {
      return searchedActiveReviewRows;
    }

    const rows = searchedActiveReviewRows.map((row, index) => ({
      row,
      index,
      avgRawCents: computeAverageCents(
        row.totalRawNetSalesCents,
        row.totalQtySold,
      ),
      avgAttributedCents: computeAverageCents(
        row.totalAttributedNetSalesCents,
        row.totalQtySold,
      ),
    }));

    rows.sort((a, b) => {
      if (candidateSortKey === "qtySold") {
        const qtyComparison = a.row.totalQtySold - b.row.totalQtySold;
        if (qtyComparison !== 0) {
          return candidateSortDirection === "asc"
            ? qtyComparison
            : qtyComparison * -1;
        }

        const salesTieBreak =
          b.row.totalAttributedNetSalesCents -
          a.row.totalAttributedNetSalesCents;
        if (salesTieBreak !== 0) return salesTieBreak;

        return a.index - b.index;
      }

      const aMetric =
        candidateSortKey === "avgRawCents"
          ? a.avgRawCents
          : a.avgAttributedCents;
      const bMetric =
        candidateSortKey === "avgRawCents"
          ? b.avgRawCents
          : b.avgAttributedCents;

      // Keep rows without a computable average at the bottom in either direction.
      if (aMetric === null && bMetric !== null) return 1;
      if (bMetric === null && aMetric !== null) return -1;

      const metricComparison = compareNullableNumber(aMetric, bMetric);
      if (metricComparison !== 0 && aMetric !== null && bMetric !== null) {
        return candidateSortDirection === "asc"
          ? metricComparison
          : metricComparison * -1;
      }

      const salesTieBreak =
        b.row.totalAttributedNetSalesCents - a.row.totalAttributedNetSalesCents;
      if (salesTieBreak !== 0) return salesTieBreak;

      const qtyTieBreak = b.row.totalQtySold - a.row.totalQtySold;
      if (qtyTieBreak !== 0) return qtyTieBreak;

      return a.index - b.index;
    });

    return rows.map((entry) => entry.row);
  }, [candidateSortDirection, candidateSortKey, searchedActiveReviewRows]);

  const onSortCandidates = (key: CandidateMetricSortKey) => {
    if (candidateSortKey === key) {
      setCandidateSortDirection((prev) => (prev === "asc" ? "desc" : "asc"));
      return;
    }
    setCandidateSortKey(key);
    setCandidateSortDirection("desc");
  };

  const candidateSortIndicator = (key: CandidateMetricSortKey): string => {
    if (candidateSortKey !== key) return "";
    return candidateSortDirection === "asc" ? " ↑" : " ↓";
  };

  const loadAttributionExclusions = useCallback(async () => {
    if (!selectedBrandKey) {
      setAttributionExclusions([]);
      setAttributionExclusionError(null);
      return;
    }

    try {
      setLoadingAttributionExclusions(true);
      setAttributionExclusionError(null);
      const payload = await fetchCogsAttributionExclusions({
        brandKey: selectedBrandKey,
        sourceSystem: salesSourceSystem,
        limit: 10000,
      });
      setAttributionExclusions(payload.rows);
    } catch (error) {
      const detail =
        error instanceof Error
          ? error.message
          : "Failed to load attribution exclusions";
      setAttributionExclusionError(detail);
    } finally {
      setLoadingAttributionExclusions(false);
    }
  }, [selectedBrandKey, salesSourceSystem]);

  useEffect(() => {
    void loadAttributionExclusions();
  }, [loadAttributionExclusions]);

  const loadComboParents = useCallback(async () => {
    if (!selectedBrandKey) {
      setComboParents([]);
      setComboParentError(null);
      return;
    }

    try {
      setLoadingComboParents(true);
      setComboParentError(null);
      const payload = await fetchCogsComboParents({
        brandKey: selectedBrandKey,
        sourceSystem: salesSourceSystem,
        limit: 10000,
      });
      setComboParents(payload.rows);
    } catch (error) {
      const detail =
        error instanceof Error ? error.message : "Failed to load combo parents";
      setComboParentError(detail);
    } finally {
      setLoadingComboParents(false);
    }
  }, [selectedBrandKey, salesSourceSystem]);

  useEffect(() => {
    void loadComboParents();
  }, [loadComboParents]);

  useEffect(() => {
    let cancelled = false;

    if (!selectedBrandKey) {
      setMappingNotesByPair({});
      setMappingNoteDraftsByPair({});
      setMappingNotesError(null);
      return () => {
        cancelled = true;
      };
    }

    (async () => {
      try {
        setLoadingMappingNotes(true);
        setMappingNotesError(null);
        const payload = await fetchCogsMappingNotes({
          brandKey: selectedBrandKey,
          sourceSystem,
          limit: 5000,
        });
        if (cancelled) return;

        const notesByPair: Record<string, string> = {};
        for (const row of payload.rows) {
          const key = mappingPairKey(row.itemId, row.buttonNameNorm);
          notesByPair[key] = row.note;
        }
        setMappingNotesByPair(notesByPair);
        setMappingNoteDraftsByPair(notesByPair);
      } catch (error) {
        if (cancelled) return;
        const detail =
          error instanceof Error
            ? error.message
            : "Failed to load mapping notes";
        setMappingNotesError(detail);
      } finally {
        if (!cancelled) {
          setLoadingMappingNotes(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [selectedBrandKey, sourceSystem]);

  const getNoteDraftValue = (itemId: string | null, buttonNameNorm: string) => {
    const pairKey = mappingPairKey(itemId, buttonNameNorm);
    return (
      mappingNoteDraftsByPair[pairKey] ?? mappingNotesByPair[pairKey] ?? ""
    );
  };

  const getSavedNoteValue = (itemId: string | null, buttonNameNorm: string) => {
    const pairKey = mappingPairKey(itemId, buttonNameNorm);
    return mappingNotesByPair[pairKey] ?? "";
  };

  const onSaveNoteForPair = async (
    itemId: string | null,
    buttonName: string,
  ) => {
    if (!selectedBrandKey) return;

    const pairKey = mappingPairKey(itemId, buttonName);
    const noteValue = getNoteDraftValue(itemId, buttonName).trim();

    try {
      setSavingNotePairKey(pairKey);
      setMappingNotesError(null);

      const payload = await saveCogsMappingNote({
        brandKey: selectedBrandKey,
        payload: {
          sourceSystem,
          itemId: itemId ?? undefined,
          buttonName,
          note: noteValue,
        },
      });

      setMappingNotesByPair((prev) => {
        const next = { ...prev };
        if (payload.note) {
          next[pairKey] = payload.note.note;
        } else {
          delete next[pairKey];
        }
        return next;
      });
      setMappingNoteDraftsByPair((prev) => ({
        ...prev,
        [pairKey]: payload.note?.note ?? "",
      }));
    } catch (error) {
      const detail =
        error instanceof Error ? error.message : "Failed to save mapping note";
      setMappingNotesError(detail);
    } finally {
      setSavingNotePairKey(null);
    }
  };

  const onCreateAttributionExclusion = async (input: {
    itemId?: string | null;
    buttonName: string;
    reason?: string | null;
    clearDraft?: boolean;
  }) => {
    if (!selectedBrandKey) return;

    const buttonName = input.buttonName.trim();
    if (!buttonName) {
      setAttributionExclusionError("Button name is required for exclusion.");
      return;
    }

    try {
      setSavingAttributionExclusion(true);
      setAttributionExclusionError(null);
      setAttributionExclusionMessage(null);

      await createCogsAttributionExclusion({
        brandKey: selectedBrandKey,
        payload: {
          sourceSystem: salesSourceSystem,
          itemId: input.itemId?.trim() || undefined,
          buttonName,
          reason: input.reason?.trim() || undefined,
        },
      });

      setAttributionExclusionMessage(
        `Excluded ${buttonName} from attribution calculations. Re-run cogs:sync-sales for historical refresh.`,
      );
      if (input.clearDraft) {
        setAttributionExclusionDraft({
          itemId: "",
          buttonName: "",
          reason: "",
        });
      }
      await loadAttributionExclusions();
    } catch (error) {
      const detail =
        error instanceof Error
          ? error.message
          : "Failed to save attribution exclusion";
      setAttributionExclusionError(detail);
    } finally {
      setSavingAttributionExclusion(false);
    }
  };

  const onDeleteAttributionExclusion = async (
    row: CogsAttributionExclusion,
  ) => {
    if (!selectedBrandKey) return;
    const rowKey = mappingPairKey(row.itemId, row.buttonNameNorm);

    try {
      setDeletingAttributionExclusionKey(rowKey);
      setAttributionExclusionError(null);
      setAttributionExclusionMessage(null);

      await deleteCogsAttributionExclusion({
        brandKey: selectedBrandKey,
        payload: {
          sourceSystem: salesSourceSystem,
          itemId: row.itemId ?? undefined,
          buttonName: row.buttonNameNorm,
        },
      });

      setAttributionExclusionMessage(
        `Removed exclusion for ${row.buttonNameNorm}. Re-run cogs:sync-sales for historical refresh.`,
      );
      await loadAttributionExclusions();
    } catch (error) {
      const detail =
        error instanceof Error
          ? error.message
          : "Failed to delete attribution exclusion";
      setAttributionExclusionError(detail);
    } finally {
      setDeletingAttributionExclusionKey(null);
    }
  };

  const onCreateComboParent = async (input: {
    itemId?: string | null;
    buttonName: string;
    reason?: string | null;
    clearDraft?: boolean;
  }) => {
    if (!selectedBrandKey) return;

    const buttonName = input.buttonName.trim();
    if (!buttonName) {
      setComboParentError("Button name is required for combo parent.");
      return;
    }

    try {
      setSavingComboParent(true);
      setComboParentError(null);
      setComboParentMessage(null);

      await createCogsComboParent({
        brandKey: selectedBrandKey,
        payload: {
          sourceSystem: salesSourceSystem,
          itemId: input.itemId?.trim() || undefined,
          buttonName,
          reason: input.reason?.trim() || undefined,
        },
      });

      setComboParentMessage(
        `Marked ${buttonName} as combo parent. This pair is now removed from review candidates.`,
      );
      if (input.clearDraft) {
        setAttributionExclusionDraft({
          itemId: "",
          buttonName: "",
          reason: "",
        });
      }
      await loadComboParents();
    } catch (error) {
      const detail =
        error instanceof Error ? error.message : "Failed to save combo parent";
      setComboParentError(detail);
    } finally {
      setSavingComboParent(false);
    }
  };

  const onDeleteComboParent = async (row: CogsComboParent) => {
    if (!selectedBrandKey) return;
    const rowKey = mappingPairKey(row.itemId, row.buttonNameNorm);

    try {
      setDeletingComboParentKey(rowKey);
      setComboParentError(null);
      setComboParentMessage(null);

      await deleteCogsComboParent({
        brandKey: selectedBrandKey,
        payload: {
          sourceSystem: salesSourceSystem,
          itemId: row.itemId ?? undefined,
          buttonName: row.buttonNameNorm,
        },
      });

      setComboParentMessage(
        `Removed combo parent marker for ${row.buttonNameNorm}.`,
      );
      await loadComboParents();
    } catch (error) {
      const detail =
        error instanceof Error
          ? error.message
          : "Failed to delete combo parent";
      setComboParentError(detail);
    } finally {
      setDeletingComboParentKey(null);
    }
  };

  const isExclusionMode = attributionListMode === "exclusions";
  const activeAttributionRulesCount = isExclusionMode
    ? attributionExclusions.length
    : comboParents.length;
  const isLoadingAttributionRules = isExclusionMode
    ? loadingAttributionExclusions
    : loadingComboParents;

  const mappedSalesTotals = useMemo(() => {
    return mappedRows.reduce(
      (acc, row) => ({
        qty: acc.qty + row.totalQtySold,
        sales: acc.sales + row.totalNetSalesCents,
      }),
      { qty: 0, sales: 0 },
    );
  }, [mappedRows]);

  const salesAvgPriceCents = useMemo(() => {
    if (!Number.isFinite(mappedSalesTotals.qty) || mappedSalesTotals.qty <= 0) {
      return null;
    }
    return mappedSalesTotals.sales / mappedSalesTotals.qty;
  }, [mappedSalesTotals.qty, mappedSalesTotals.sales]);

  const usfoodsAvgSellingPriceCents =
    selectedItemSummary?.dbSellingPriceCents ?? null;
  const usfoodsCostPerUnitCents = selectedItemSummary?.dbCostCents ?? null;

  const usfoodsDbFoodCostPct = useMemo(() => {
    if (usfoodsCostPerUnitCents === null) return null;
    if (
      !Number.isFinite(usfoodsCostPerUnitCents) ||
      usfoodsCostPerUnitCents < 0
    ) {
      return null;
    }
    if (usfoodsAvgSellingPriceCents === null) return null;
    if (
      !Number.isFinite(usfoodsAvgSellingPriceCents) ||
      usfoodsAvgSellingPriceCents <= 0
    ) {
      return null;
    }
    return (usfoodsCostPerUnitCents / usfoodsAvgSellingPriceCents) * 100;
  }, [usfoodsCostPerUnitCents, usfoodsAvgSellingPriceCents]);

  const salesBasedFoodCostPct = useMemo(() => {
    if (usfoodsCostPerUnitCents === null) return null;
    if (
      !Number.isFinite(usfoodsCostPerUnitCents) ||
      usfoodsCostPerUnitCents < 0
    ) {
      return null;
    }
    if (salesAvgPriceCents === null) return null;
    if (!Number.isFinite(salesAvgPriceCents) || salesAvgPriceCents <= 0) {
      return null;
    }
    return (usfoodsCostPerUnitCents / salesAvgPriceCents) * 100;
  }, [usfoodsCostPerUnitCents, salesAvgPriceCents]);

  const onOpenReceipts = async (target: ReceiptTarget) => {
    if (!selectedBrandKey) return;

    setReceiptTargetRow(target);
    setShowReceiptModal(true);
    setReceiptExamples([]);
    setReceiptExamplesError(null);
    setReceiptExamplesHasMore(false);
    setLoadingMoreReceiptExamples(false);
    setSelectedReceiptExample(null);
    setReceiptDetail(null);
    setReceiptDetailError(null);

    try {
      setLoadingReceiptExamples(true);
      const payload = await fetchCogsMappingReceiptExamples({
        brandKey: selectedBrandKey,
        startDate,
        endDate,
        sourceSystem,
        buttonName: target.buttonNameNorm,
        itemId: target.itemId ?? undefined,
        limit: RECEIPT_PAGE_SIZE,
        offset: 0,
        storeIdNum: selectedStoreIdNum,
      });
      setReceiptExamples(payload.rows);
      setReceiptExamplesHasMore(payload.rows.length === RECEIPT_PAGE_SIZE);
    } catch (error) {
      const detail =
        error instanceof Error
          ? error.message
          : "Failed to load example receipts";
      setReceiptExamplesError(detail);
      setReceiptExamplesHasMore(false);
    } finally {
      setLoadingReceiptExamples(false);
    }
  };

  const onLoadMoreReceipts = async () => {
    if (!selectedBrandKey || !receiptTargetRow) return;
    if (loadingReceiptExamples || loadingMoreReceiptExamples) return;
    if (!receiptExamplesHasMore) return;

    try {
      setLoadingMoreReceiptExamples(true);
      setReceiptExamplesError(null);

      const payload = await fetchCogsMappingReceiptExamples({
        brandKey: selectedBrandKey,
        startDate,
        endDate,
        sourceSystem,
        buttonName: receiptTargetRow.buttonNameNorm,
        itemId: receiptTargetRow.itemId ?? undefined,
        limit: RECEIPT_PAGE_SIZE,
        offset: receiptExamples.length,
        storeIdNum: selectedStoreIdNum,
      });

      setReceiptExamples((prev) => [...prev, ...payload.rows]);
      setReceiptExamplesHasMore(payload.rows.length === RECEIPT_PAGE_SIZE);
    } catch (error) {
      const detail =
        error instanceof Error
          ? error.message
          : "Failed to load more example receipts";
      setReceiptExamplesError(detail);
    } finally {
      setLoadingMoreReceiptExamples(false);
    }
  };

  const onCloseReceipts = () => {
    setShowReceiptModal(false);
    setReceiptTargetRow(null);
    setReceiptExamples([]);
    setReceiptExamplesError(null);
    setReceiptExamplesHasMore(false);
    setSelectedReceiptExample(null);
    setReceiptDetail(null);
    setReceiptDetailError(null);
    setLoadingReceiptExamples(false);
    setLoadingMoreReceiptExamples(false);
    setLoadingReceiptDetail(false);
  };

  const onViewReceiptDetail = async (example: CogsMappingReceiptExample) => {
    if (!selectedBrandKey) return;
    setSelectedReceiptExample(example);
    setReceiptDetail(null);
    setReceiptDetailError(null);

    try {
      setLoadingReceiptDetail(true);
      const payload = await fetchCogsReceiptDetails({
        brandKey: selectedBrandKey,
        businessDate: example.businessDate,
        storeIdNum: example.storeIdNum,
        receiptKey: example.receiptKey,
        sourceSystem,
      });
      setReceiptDetail(payload.receipt);
      if (!payload.receipt) {
        setReceiptDetailError("No receipt details found for this check.");
      }
    } catch (error) {
      const detail =
        error instanceof Error
          ? error.message
          : "Failed to load receipt detail";
      setReceiptDetailError(detail);
    } finally {
      setLoadingReceiptDetail(false);
    }
  };

  const onSortItems = (key: ItemSortKey) => {
    if (itemSortKey === key) {
      setItemSortDirection((prev) => (prev === "asc" ? "desc" : "asc"));
      return;
    }

    setItemSortKey(key);
    setItemSortDirection(ITEM_SORT_DEFAULT_DIRECTION[key]);
  };

  const renderSortHeader = (
    label: string,
    key: ItemSortKey,
    align: "start" | "end" = "start",
  ) => (
    <button
      type="button"
      className={`btn btn-link p-0 text-decoration-none fw-semibold ${
        align === "end" ? "w-100 text-end" : ""
      }`}
      onClick={() => onSortItems(key)}
    >
      {label}
      {sortIndicator(itemSortKey, itemSortDirection, key)}
    </button>
  );

  return (
    <Fragment>
      <Seo title="COGS Model" />

      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-2 mb-4">
        <div>
          <h1 className="page-title fw-semibold fs-20 mb-1">COGS Model</h1>
          <div className="text-muted fs-13">
            Guided one-by-one mapping review, costs, and food-cost metrics
          </div>
        </div>
      </div>

      <Card className="custom-card mb-4">
        <Card.Body className="d-flex flex-wrap align-items-end gap-3">
          {showBrandSelect ? (
            <div style={{ minWidth: 220 }}>
              <Form.Label className="text-muted mb-1">Brand</Form.Label>
              <Form.Select
                value={selectedBrandKey}
                onChange={(e) => onSelectBrand(e.target.value)}
                disabled={loadingBrands}
              >
                {!selectedBrandKey ? (
                  <option value="" disabled>
                    Select brand
                  </option>
                ) : null}
                {brands.map((brand) => {
                  const disabledMessage = getCogsBrandDisabledMessage(brand);
                  return (
                    <option
                      key={brand}
                      value={brand}
                      disabled={disabledMessage !== null}
                      title={disabledMessage ?? undefined}
                    >
                      {disabledMessage
                        ? `${getBrandName(brand)} - ${disabledMessage}`
                        : getBrandName(brand)}
                    </option>
                  );
                })}
              </Form.Select>
            </div>
          ) : (
            <div style={{ minWidth: 220 }}>
              <Form.Label className="text-muted mb-1">Brand</Form.Label>
              <div className="fw-semibold">{headerBrandLabel}</div>
            </div>
          )}

          <div>
            <Form.Label className="text-muted mb-1">Start Date</Form.Label>
            <Form.Control
              type="date"
              value={startDate}
              max={endDate}
              onChange={(e) => setStartDate(e.target.value)}
            />
          </div>

          <div>
            <Form.Label className="text-muted mb-1">End Date</Form.Label>
            <Form.Control
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
            />
          </div>

          <div style={{ minWidth: 220 }}>
            <Form.Label className="text-muted mb-1">Store Filter</Form.Label>
            <Form.Select
              value={selectedStoreIdNum ?? ""}
              onChange={(e) => {
                const raw = e.target.value;
                if (!raw) {
                  setSelectedStoreIdNum(null);
                  return;
                }
                const n = Number.parseInt(raw, 10);
                setSelectedStoreIdNum(Number.isFinite(n) && n > 0 ? n : null);
              }}
              disabled={loadingStores}
            >
              <option value="">All accessible stores</option>
              {storeOptions.map((store) => (
                <option key={store.storeIdNum} value={store.storeIdNum}>
                  {store.label}
                </option>
              ))}
            </Form.Select>
          </div>

          <div className="ms-auto d-flex align-items-center gap-2">
            <Badge bg="light" text="dark">
              {selectedStoreLabel}
            </Badge>
            <Button
              type="button"
              onClick={() => void refreshData()}
              disabled={loadingData}
            >
              {loadingData ? "Loading..." : "Refresh"}
            </Button>
          </div>
        </Card.Body>
      </Card>

      {brandError ? <Alert variant="danger">{brandError}</Alert> : null}
      {storesError ? <Alert variant="danger">{storesError}</Alert> : null}
      {cogsItemsError ? <Alert variant="danger">{cogsItemsError}</Alert> : null}
      {dataError ? <Alert variant="danger">{dataError}</Alert> : null}
      {storeItemsError ? (
        <Alert variant="danger">{storeItemsError}</Alert>
      ) : null}
      {mappingNotesError ? (
        <Alert variant="danger">{mappingNotesError}</Alert>
      ) : null}
      {attributionExclusionError ? (
        <Alert variant="danger">{attributionExclusionError}</Alert>
      ) : null}
      {comboParentError ? (
        <Alert variant="danger">{comboParentError}</Alert>
      ) : null}
      {actionError ? <Alert variant="danger">{actionError}</Alert> : null}
      {actionMessage ? <Alert variant="success">{actionMessage}</Alert> : null}
      {attributionExclusionMessage ? (
        <Alert variant="success">{attributionExclusionMessage}</Alert>
      ) : null}
      {comboParentMessage ? (
        <Alert variant="success">{comboParentMessage}</Alert>
      ) : null}

      {loadingData ? (
        <Card className="custom-card mb-4">
          <Card.Body className="text-center py-5">
            <Spinner animation="border" />
            <div className="text-muted mt-2">Loading COGS data...</div>
          </Card.Body>
        </Card>
      ) : null}

      <Card className="custom-card mb-4">
        <Card.Header className="d-flex align-items-center justify-content-between gap-2">
          <Card.Title className="mb-0">Attribution Controls</Card.Title>
          <div className="d-flex align-items-center gap-2">
            <Form.Select
              size="sm"
              value={attributionListMode}
              onChange={(e) =>
                setAttributionListMode(e.target.value as AttributionListMode)
              }
              style={{ minWidth: 220 }}
            >
              <option value="exclusions">Exclusions</option>
              <option value="comboParents">Combo Parents</option>
            </Form.Select>
            <Badge bg="light" text="dark">
              {isLoadingAttributionRules
                ? "..."
                : `${activeAttributionRulesCount} total`}
            </Badge>
            <Button
              type="button"
              size="sm"
              variant="outline-secondary"
              onClick={() =>
                setShowAttributionExclusions((previous) => !previous)
              }
              aria-expanded={showAttributionExclusions}
            >
              {showAttributionExclusions ? "Minimize" : "Expand"}
            </Button>
          </div>
        </Card.Header>
        {showAttributionExclusions ? (
          <Card.Body>
            {isExclusionMode ? (
              <div className="text-muted mb-3">
                Excluded pairs are removed from combo attribution calculations
                in
                <code className="ms-1">cogs:sync-sales</code>. Re-run sync to
                apply changes to historical periods.
              </div>
            ) : (
              <div className="text-muted mb-3">
                Combo parent markers keep parent buttons out of review
                candidates, so mapping effort stays focused on child items.
              </div>
            )}

            <Row className="g-2 align-items-end mb-3">
              <Col md={2}>
                <Form.Label className="mb-1">Item ID (optional)</Form.Label>
                <Form.Control
                  value={attributionExclusionDraft.itemId}
                  onChange={(e) =>
                    setAttributionExclusionDraft((prev) => ({
                      ...prev,
                      itemId: e.target.value,
                    }))
                  }
                  placeholder="e.g. 8962"
                />
              </Col>
              <Col md={4}>
                <Form.Label className="mb-1">Button Name (required)</Form.Label>
                <Form.Control
                  value={attributionExclusionDraft.buttonName}
                  onChange={(e) =>
                    setAttributionExclusionDraft((prev) => ({
                      ...prev,
                      buttonName: e.target.value,
                    }))
                  }
                  placeholder="e.g. therustycombo"
                />
              </Col>
              <Col md={4}>
                <Form.Label className="mb-1">Reason (optional)</Form.Label>
                <Form.Control
                  value={attributionExclusionDraft.reason}
                  onChange={(e) =>
                    setAttributionExclusionDraft((prev) => ({
                      ...prev,
                      reason: e.target.value,
                    }))
                  }
                  placeholder={
                    isExclusionMode
                      ? "e.g. packaging / non-food"
                      : "e.g. combo parent header"
                  }
                />
              </Col>
              <Col md={2} className="d-grid">
                <Button
                  type="button"
                  variant={
                    isExclusionMode ? "outline-warning" : "outline-secondary"
                  }
                  onClick={() => {
                    if (isExclusionMode) {
                      void onCreateAttributionExclusion({
                        itemId: attributionExclusionDraft.itemId,
                        buttonName: attributionExclusionDraft.buttonName,
                        reason: attributionExclusionDraft.reason,
                        clearDraft: true,
                      });
                      return;
                    }

                    void onCreateComboParent({
                      itemId: attributionExclusionDraft.itemId,
                      buttonName: attributionExclusionDraft.buttonName,
                      reason: attributionExclusionDraft.reason,
                      clearDraft: true,
                    });
                  }}
                  disabled={
                    savingAttributionExclusion ||
                    savingComboParent ||
                    !attributionExclusionDraft.buttonName.trim()
                  }
                >
                  {isExclusionMode
                    ? savingAttributionExclusion
                      ? "Saving..."
                      : "Add Exclusion"
                    : savingComboParent
                      ? "Saving..."
                      : "Add Combo Parent"}
                </Button>
              </Col>
            </Row>

            {isLoadingAttributionRules ? (
              <div className="text-center py-3">
                <Spinner animation="border" size="sm" />
                <div className="text-muted mt-2">
                  {isExclusionMode
                    ? "Loading exclusions..."
                    : "Loading combo parents..."}
                </div>
              </div>
            ) : (
              <Table responsive hover className="mb-0">
                <thead>
                  <tr>
                    <th>Item ID</th>
                    <th>Button Name</th>
                    <th>Reason</th>
                    <th>Updated</th>
                    <th className="text-end">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {isExclusionMode
                    ? attributionExclusions.map((row) => {
                        const rowKey = mappingPairKey(
                          row.itemId,
                          row.buttonNameNorm,
                        );
                        return (
                          <tr key={row.id}>
                            <td>{row.itemId || "(any item id)"}</td>
                            <td>{row.buttonNameNorm}</td>
                            <td>{row.reason || "-"}</td>
                            <td>{row.updatedAt}</td>
                            <td className="text-end">
                              <Button
                                size="sm"
                                variant="outline-danger"
                                onClick={() =>
                                  void onDeleteAttributionExclusion(row)
                                }
                                disabled={
                                  deletingAttributionExclusionKey === rowKey
                                }
                              >
                                {deletingAttributionExclusionKey === rowKey
                                  ? "Removing..."
                                  : "Remove"}
                              </Button>
                            </td>
                          </tr>
                        );
                      })
                    : comboParents.map((row) => {
                        const rowKey = mappingPairKey(
                          row.itemId,
                          row.buttonNameNorm,
                        );
                        return (
                          <tr key={row.id}>
                            <td>{row.itemId || "(any item id)"}</td>
                            <td>{row.buttonNameNorm}</td>
                            <td>{row.reason || "-"}</td>
                            <td>{row.updatedAt}</td>
                            <td className="text-end">
                              <Button
                                size="sm"
                                variant="outline-danger"
                                onClick={() => void onDeleteComboParent(row)}
                                disabled={deletingComboParentKey === rowKey}
                              >
                                {deletingComboParentKey === rowKey
                                  ? "Removing..."
                                  : "Remove"}
                              </Button>
                            </td>
                          </tr>
                        );
                      })}
                  {activeAttributionRulesCount === 0 ? (
                    <tr>
                      <td colSpan={5} className="text-center text-muted py-3">
                        {isExclusionMode
                          ? "No exclusions configured."
                          : "No combo parents configured."}
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </Table>
            )}
          </Card.Body>
        ) : (
          <Card.Body className="py-2">
            <div className="text-muted small">
              Section minimized. Click <strong>Expand</strong> to manage
              exclusions and combo parents.
            </div>
          </Card.Body>
        )}
      </Card>

      <Card className="custom-card mb-4">
        <Card.Header>
          <Card.Title className="mb-0">Direct Mapping Review</Card.Title>
        </Card.Header>
        <Card.Body>
          <Row className="g-3 align-items-end mb-3">
            <Col lg={4}>
              <Form.Label className="mb-1">Recipe Search</Form.Label>
              <Form.Control
                value={itemSearch}
                onChange={(e) => setItemSearch(e.target.value)}
                placeholder="Search name, category, or COGS ID"
              />
            </Col>
            <Col lg={8}>
              <Form.Label className="mb-1">
                Selected Recipe Menu Item
              </Form.Label>
              <Form.Select
                value={selectedCogsItemId ?? ""}
                onChange={(e) => {
                  const raw = e.target.value;
                  const parsed = Number.parseInt(raw, 10);
                  setSelectedCogsItemId(
                    Number.isFinite(parsed) && parsed > 0 ? parsed : null,
                  );
                }}
                disabled={loadingCogsItems}
              >
                <option value="">
                  {loadingCogsItems ? "Loading items..." : "Select recipe item"}
                </option>
                {filteredCogsItems.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.canonicalName} #{item.id}
                    {item.category
                      ? ` [menuItemCategoryID: ${item.category}]`
                      : ""}
                  </option>
                ))}
              </Form.Select>
            </Col>
          </Row>

          {selectedCogsItem ? (
            <div className="mb-3">
              <div className="text-muted">
                Mapping target:{" "}
                <strong>{selectedCogsItem.canonicalName}</strong>{" "}
                <span className="text-muted">#{selectedCogsItem.id}</span>
                {selectedCogsItem.category
                  ? ` · menuItemCategoryID: ${selectedCogsItem.category}`
                  : ""}
              </div>
              <div className="d-flex flex-wrap gap-3 mt-2">
                <div className="border rounded px-3 py-2 bg-light">
                  <div className="text-muted fs-12">
                    Avg Selling Price (Sales)
                  </div>
                  <div className="fw-semibold fs-6">
                    {formatCurrencyFromCentsDecimal(salesAvgPriceCents)}
                  </div>
                  <div className="text-muted fs-11">
                    Net sales divided by quantity
                  </div>
                </div>
                <div className="border rounded px-3 py-2 bg-light">
                  <div className="text-muted fs-12">
                    Avg Selling Price (USFoods DB)
                  </div>
                  <div className="fw-semibold fs-6">
                    {formatCurrencyFromCentsDecimal(
                      usfoodsAvgSellingPriceCents,
                    )}
                  </div>
                  <div className="text-muted fs-11">
                    Hardcoded selling price from our DB
                  </div>
                </div>
                <div className="border rounded px-3 py-2 bg-light">
                  <div className="text-muted fs-12">
                    Cost / Unit (USFoods DB)
                  </div>
                  <div className="fw-semibold fs-6">
                    {formatCurrencyFromCentsDecimal(usfoodsCostPerUnitCents)}
                  </div>
                  <div className="text-muted fs-11">
                    Hardcoded cost per unit from our DB
                  </div>
                </div>
                <div className="border rounded px-3 py-2 bg-light">
                  <div className="text-muted fs-12">Theoretical</div>
                  <div className="fw-semibold fs-6">
                    {formatPercent(usfoodsDbFoodCostPct)}
                  </div>
                  <div className="text-muted fs-11">
                    DB cost per unit divided by DB hardcoded selling price
                  </div>
                </div>
                <div className="border rounded px-3 py-2 bg-light">
                  <div className="text-muted fs-12">Actual</div>
                  <div className="fw-semibold fs-6">
                    {formatPercent(salesBasedFoodCostPct)}
                  </div>
                  <div className="text-muted fs-11">
                    DB cost per unit divided by sales-based avg selling price
                  </div>
                </div>
              </div>
              <div className="text-muted fs-12 mt-2">
                Sales-based numbers use current mapped rows for the selected
                date and store filters.
              </div>
              {loadingSelectedItemSummary ? (
                <div className="text-muted fs-12 mt-2">
                  Loading selected item price/cost summary...
                </div>
              ) : null}
              {selectedItemSummaryError ? (
                <Alert variant="warning" className="mt-2 mb-0">
                  {selectedItemSummaryError}
                </Alert>
              ) : null}
            </div>
          ) : (
            <Alert variant="warning" className="mb-3">
              Select a recipe menu item before approving candidates.
            </Alert>
          )}

          <div className="mb-4">
            <div className="fw-semibold mb-2">
              Current Mappings For Selected Recipe
            </div>
            {loadingMappedRows ? (
              <div className="text-center py-4">
                <Spinner animation="border" size="sm" />
                <div className="text-muted mt-2">Loading mapped rows...</div>
              </div>
            ) : (
              <Table responsive hover className="mb-0">
                <thead>
                  <tr>
                    <th>Item ID</th>
                    <th>Button Name</th>
                    <th className="text-center">Standalone</th>
                    <th className="text-end">Qty</th>
                    <th className="text-end">Net Sales</th>
                    <th className="text-end">Avg Price (Raw)</th>
                    <th className="text-end">Avg Price (Attributed)</th>
                    <th>Notes</th>
                    <th>Updated</th>
                    <th className="text-end">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {mappedRows.map((row) => {
                    const pairKey = mappingPairKey(
                      row.itemId,
                      row.buttonNameNorm,
                    );
                    const savedNote = getSavedNoteValue(
                      row.itemId,
                      row.buttonNameNorm,
                    );
                    const draftNote = getNoteDraftValue(
                      row.itemId,
                      row.buttonNameNorm,
                    );
                    const isDirty = draftNote.trim() !== savedNote.trim();

                    return (
                      <tr key={row.id}>
                        <td>{row.itemId ?? "-"}</td>
                        <td>{row.buttonNameNorm}</td>
                        <td className="text-center">
                          <Badge bg={row.isStandalone ? "success" : "warning"}>
                            {row.isStandalone ? "true" : "false"}
                          </Badge>
                        </td>
                        <td className="text-end">
                          {row.totalQtySold.toLocaleString("en-US")}
                        </td>
                        <td className="text-end">
                          {formatCurrencyCents(row.totalRawNetSalesCents)}
                        </td>
                        <td className="text-end">
                          {formatAveragePrice(
                            row.totalRawNetSalesCents,
                            row.totalQtySold,
                          )}
                        </td>
                        <td className="text-end">
                          {formatAveragePrice(
                            row.totalAttributedNetSalesCents,
                            row.totalQtySold,
                          )}
                        </td>
                        <td style={{ minWidth: 320 }}>
                          <div className="d-flex gap-2 mb-1">
                            <Form.Control
                              size="sm"
                              value={draftNote}
                              onChange={(e) => {
                                setMappingNoteDraftsByPair((prev) => ({
                                  ...prev,
                                  [pairKey]: e.target.value,
                                }));
                              }}
                              placeholder={
                                loadingMappingNotes
                                  ? "Loading notes..."
                                  : "Add mapping note"
                              }
                            />
                            <Button
                              size="sm"
                              variant="outline-secondary"
                              onClick={() =>
                                void onSaveNoteForPair(
                                  row.itemId,
                                  row.buttonNameNorm,
                                )
                              }
                              disabled={savingNotePairKey === pairKey}
                            >
                              {savingNotePairKey === pairKey
                                ? "Saving..."
                                : isDirty
                                  ? "Save"
                                  : "Saved"}
                            </Button>
                          </div>
                          {savedNote ? (
                            <div className="text-muted fs-11">
                              Saved note: {savedNote}
                            </div>
                          ) : (
                            <div className="text-muted fs-11">
                              No saved note
                            </div>
                          )}
                        </td>
                        <td>{row.updatedAt}</td>
                        <td className="text-end">
                          <div className="d-inline-flex gap-2">
                            <Button
                              size="sm"
                              variant="outline-primary"
                              onClick={() =>
                                void onOpenReceipts({
                                  key: `mapped:${row.id}`,
                                  itemId: row.itemId ?? null,
                                  buttonNameNorm: row.buttonNameNorm,
                                })
                              }
                              disabled={
                                loadingReceiptExamples &&
                                receiptTargetRow?.key === `mapped:${row.id}`
                              }
                            >
                              {loadingReceiptExamples &&
                              receiptTargetRow?.key === `mapped:${row.id}`
                                ? "Loading..."
                                : "Receipts"}
                            </Button>
                            <Button
                              size="sm"
                              variant="outline-warning"
                              onClick={() =>
                                void onCreateAttributionExclusion({
                                  itemId: row.itemId,
                                  buttonName: row.buttonNameNorm,
                                  reason: "Excluded from COGS attribution",
                                })
                              }
                              disabled={
                                savingAttributionExclusion || savingComboParent
                              }
                            >
                              Exclude
                            </Button>
                            <Button
                              size="sm"
                              variant="outline-secondary"
                              onClick={() =>
                                void onCreateComboParent({
                                  itemId: row.itemId,
                                  buttonName: row.buttonNameNorm,
                                  reason: "Marked as combo parent",
                                })
                              }
                              disabled={
                                savingAttributionExclusion || savingComboParent
                              }
                            >
                              Combo Parent
                            </Button>
                            <Button
                              size="sm"
                              variant="outline-danger"
                              onClick={() => void onDisapproveMapping(row)}
                              disabled={savingMappingDecision}
                            >
                              Disapprove
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {mappedRows.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="text-center text-muted py-3">
                        {selectedCogsItemId
                          ? "No approved mappings for selected recipe item."
                          : "Select a recipe item to view current mappings."}
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </Table>
            )}
          </div>

          <div className="d-flex gap-2 mb-3 flex-wrap">
            <Button
              variant={reviewTab === "revenue" ? "primary" : "outline-primary"}
              onClick={() => setReviewTab("revenue")}
            >
              Revenue Candidates ({reviewBuckets.revenue.length})
            </Button>
            <Button
              variant={reviewTab === "zero" ? "secondary" : "outline-secondary"}
              onClick={() => setReviewTab("zero")}
            >
              Zero-Sales / Modifier-like ({reviewBuckets.zero.length})
            </Button>
          </div>

          <Row className="g-2 align-items-end mb-3">
            <Col md={6} lg={4}>
              <Form.Label className="mb-1">Candidate Search</Form.Label>
              <Form.Control
                value={candidateSearch}
                onChange={(e) => setCandidateSearch(e.target.value)}
                placeholder="Search button name or item ID"
              />
            </Col>
            <Col>
              <div className="text-muted fs-12">
                Showing {sortedActiveReviewRows.length} of{" "}
                {prioritizedActiveReviewRows.length} candidates in this tab.
                {candidateSortKey === "default"
                  ? " Click Qty or Avg Price column headers to sort."
                  : ` Sorted by ${
                      candidateSortKey === "qtySold"
                        ? "Qty"
                        : candidateSortKey === "avgRawCents"
                          ? "Avg Price (Raw)"
                          : "Avg Price (Attributed)"
                    } (${candidateSortDirection === "asc" ? "Low to High" : "High to Low"}).`}
              </div>
            </Col>
          </Row>

          <Table responsive hover className="mb-0">
            <thead>
              <tr>
                <th>Item ID</th>
                <th>Button Name</th>
                <th className="text-center">Standalone</th>
                <th className="text-end">
                  <button
                    type="button"
                    className="btn btn-link p-0 text-decoration-none fw-semibold w-100 text-end"
                    onClick={() => onSortCandidates("qtySold")}
                  >
                    Qty
                    {candidateSortIndicator("qtySold")}
                  </button>
                </th>
                <th className="text-end">Net Sales</th>
                <th className="text-end">Attributed Sales</th>
                <th className="text-end">
                  <button
                    type="button"
                    className="btn btn-link p-0 text-decoration-none fw-semibold w-100 text-end"
                    onClick={() => onSortCandidates("avgRawCents")}
                  >
                    Avg Price (Raw)
                    {candidateSortIndicator("avgRawCents")}
                  </button>
                </th>
                <th className="text-end">
                  <button
                    type="button"
                    className="btn btn-link p-0 text-decoration-none fw-semibold w-100 text-end"
                    onClick={() => onSortCandidates("avgAttributedCents")}
                  >
                    Avg Price (Attributed)
                    {candidateSortIndicator("avgAttributedCents")}
                  </button>
                </th>
                <th>Seen Window</th>
                <th>ID Reuse Risk</th>
                <th>Notes</th>
                <th className="text-end">Actions</th>
              </tr>
            </thead>
            <tbody>
              {sortedActiveReviewRows.map((row) => {
                const pairKey = mappingPairKey(row.itemId, row.buttonNameNorm);
                const savedNote = getSavedNoteValue(
                  row.itemId,
                  row.buttonNameNorm,
                );
                const draftNote = getNoteDraftValue(
                  row.itemId,
                  row.buttonNameNorm,
                );
                const isDirty = draftNote.trim() !== savedNote.trim();

                return (
                  <tr key={`${row.itemId}-${row.buttonNameNorm}`}>
                    <td>{row.itemId}</td>
                    <td>{row.buttonNameNorm}</td>
                    <td className="text-center">
                      <Badge bg={row.isStandalone ? "success" : "warning"}>
                        {row.isStandalone ? "true" : "false"}
                      </Badge>
                    </td>
                    <td className="text-end">
                      {row.totalQtySold.toLocaleString("en-US")}
                    </td>
                    <td className="text-end">
                      {formatCurrencyCents(row.totalRawNetSalesCents)}
                    </td>
                    <td className="text-end">
                      {formatCurrencyCents(row.totalAttributedNetSalesCents)}
                    </td>
                    <td className="text-end">
                      {formatAveragePrice(
                        row.totalRawNetSalesCents,
                        row.totalQtySold,
                      )}
                    </td>
                    <td className="text-end">
                      {formatAveragePrice(
                        row.totalAttributedNetSalesCents,
                        row.totalQtySold,
                      )}
                    </td>
                    <td>
                      {row.firstSeenDate} to {row.lastSeenDate}
                    </td>
                    <td>
                      {row.distinctButtonCountForItemId > 1 ? (
                        <Badge bg="warning" text="dark">
                          {row.distinctButtonCountForItemId} buttons for same
                          item_id
                        </Badge>
                      ) : (
                        <Badge bg="success">single button</Badge>
                      )}
                    </td>
                    <td style={{ minWidth: 320 }}>
                      <div className="d-flex gap-2 mb-1">
                        <Form.Control
                          size="sm"
                          value={draftNote}
                          onChange={(e) => {
                            setMappingNoteDraftsByPair((prev) => ({
                              ...prev,
                              [pairKey]: e.target.value,
                            }));
                          }}
                          placeholder={
                            loadingMappingNotes
                              ? "Loading notes..."
                              : "Add mapping note"
                          }
                        />
                        <Button
                          size="sm"
                          variant="outline-secondary"
                          onClick={() =>
                            void onSaveNoteForPair(
                              row.itemId,
                              row.buttonNameNorm,
                            )
                          }
                          disabled={savingNotePairKey === pairKey}
                        >
                          {savingNotePairKey === pairKey
                            ? "Saving..."
                            : isDirty
                              ? "Save"
                              : "Saved"}
                        </Button>
                      </div>
                      {savedNote ? (
                        <div className="text-muted fs-11">
                          Saved note: {savedNote}
                        </div>
                      ) : (
                        <div className="text-muted fs-11">No saved note</div>
                      )}
                    </td>
                    <td className="text-end">
                      <div className="d-inline-flex gap-2">
                        <Button
                          size="sm"
                          variant="outline-primary"
                          onClick={() =>
                            void onOpenReceipts({
                              key: `candidate:${row.itemId}:${row.buttonNameNorm}`,
                              itemId: row.itemId,
                              buttonNameNorm: row.buttonNameNorm,
                            })
                          }
                          disabled={
                            loadingReceiptExamples &&
                            receiptTargetRow?.key ===
                              `candidate:${row.itemId}:${row.buttonNameNorm}`
                          }
                        >
                          {loadingReceiptExamples &&
                          receiptTargetRow?.key ===
                            `candidate:${row.itemId}:${row.buttonNameNorm}`
                            ? "Loading..."
                            : "Receipts"}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline-warning"
                          onClick={() =>
                            void onCreateAttributionExclusion({
                              itemId: row.itemId,
                              buttonName: row.buttonNameNorm,
                              reason: "Excluded from COGS attribution",
                            })
                          }
                          disabled={
                            savingAttributionExclusion || savingComboParent
                          }
                        >
                          Exclude
                        </Button>
                        <Button
                          size="sm"
                          variant="outline-secondary"
                          onClick={() =>
                            void onCreateComboParent({
                              itemId: row.itemId,
                              buttonName: row.buttonNameNorm,
                              reason: "Marked as combo parent",
                            })
                          }
                          disabled={
                            savingAttributionExclusion || savingComboParent
                          }
                        >
                          Combo Parent
                        </Button>
                        <Button
                          size="sm"
                          onClick={() => void onApproveCandidate(row)}
                          disabled={
                            savingMappingDecision || !selectedCogsItemId
                          }
                        >
                          Approve
                        </Button>
                        <Button
                          size="sm"
                          variant="outline-danger"
                          onClick={() => void onRejectCandidate(row)}
                          disabled={savingMappingDecision}
                        >
                          Reject
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {sortedActiveReviewRows.length === 0 ? (
                <tr>
                  <td colSpan={12} className="text-center text-muted py-3">
                    {candidateSearch.trim()
                      ? "No candidates match your search in this tab."
                      : "No candidates in this tab for current filters."}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </Table>
        </Card.Body>
      </Card>

      <Modal
        show={showReceiptModal}
        onHide={onCloseReceipts}
        size="xl"
        centered
      >
        <Modal.Header closeButton>
          <Modal.Title>
            Receipt Examples
            {receiptTargetRow ? (
              <span className="text-muted fs-13">
                {" "}
                · {receiptTargetRow.buttonNameNorm}
                {receiptTargetRow.itemId ? ` (${receiptTargetRow.itemId})` : ""}
              </span>
            ) : null}
          </Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {loadingReceiptExamples ? (
            <div className="text-center py-4">
              <Spinner animation="border" size="sm" />
              <div className="text-muted mt-2">Loading example receipts...</div>
            </div>
          ) : null}

          {receiptExamplesError ? (
            <Alert variant="danger">{receiptExamplesError}</Alert>
          ) : null}

          {!loadingReceiptExamples ? (
            <>
              <div className="fw-semibold mb-2">Example Receipts JSON</div>
              <pre
                className="bg-light border rounded p-3 mb-3"
                style={{ maxHeight: 220, overflow: "auto" }}
              >
                {JSON.stringify(receiptExamples, null, 2)}
              </pre>

              <Table responsive hover className="mb-3">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Store</th>
                    <th>Receipt Key</th>
                    <th className="text-end">Qty</th>
                    <th className="text-end">Net Sales</th>
                    <th className="text-end">Attributed Sales</th>
                    <th className="text-end">Avg Price (Raw)</th>
                    <th className="text-end">Avg Price (Attributed)</th>
                    <th className="text-end">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {receiptExamples.map((example) => (
                    <tr
                      key={`${example.storeIdNum}-${example.businessDate}-${example.receiptKey}`}
                    >
                      <td>{example.businessDate}</td>
                      <td>
                        {example.storeName
                          ? `${example.storeName} (#${example.storeIdNum})`
                          : `Store #${example.storeIdNum}`}
                      </td>
                      <td>{example.receiptKey}</td>
                      <td className="text-end">
                        {example.matchedQty.toLocaleString("en-US")}
                      </td>
                      <td className="text-end">
                        {formatCurrencyCents(example.matchedNetSalesCents)}
                      </td>
                      <td className="text-end">
                        {formatCurrencyCents(
                          example.matchedAttributedNetSalesCents,
                        )}
                      </td>
                      <td className="text-end">
                        {formatAveragePrice(
                          example.matchedNetSalesCents,
                          example.matchedQty,
                        )}
                      </td>
                      <td className="text-end">
                        {formatAveragePrice(
                          example.matchedAttributedNetSalesCents,
                          example.matchedQty,
                        )}
                      </td>
                      <td className="text-end">
                        <Button
                          size="sm"
                          variant="outline-primary"
                          onClick={() => void onViewReceiptDetail(example)}
                          disabled={
                            loadingReceiptDetail &&
                            selectedReceiptExample?.receiptKey ===
                              example.receiptKey &&
                            selectedReceiptExample?.businessDate ===
                              example.businessDate &&
                            selectedReceiptExample?.storeIdNum ===
                              example.storeIdNum
                          }
                        >
                          {loadingReceiptDetail &&
                          selectedReceiptExample?.receiptKey ===
                            example.receiptKey
                            ? "Loading..."
                            : "View Full Receipt"}
                        </Button>
                      </td>
                    </tr>
                  ))}
                  {receiptExamples.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="text-center text-muted py-3">
                        No receipt examples found for this mapping in the
                        selected date/store filters.
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </Table>

              {receiptExamples.length > 0 ? (
                <div className="d-flex justify-content-end align-items-center gap-2 mb-3">
                  {loadingMoreReceiptExamples ? (
                    <span className="text-muted fs-13 d-inline-flex align-items-center gap-2">
                      <Spinner animation="border" size="sm" />
                      Loading more...
                    </span>
                  ) : null}
                  <Button
                    size="sm"
                    variant="outline-secondary"
                    onClick={() => void onLoadMoreReceipts()}
                    disabled={
                      loadingMoreReceiptExamples ||
                      loadingReceiptExamples ||
                      !receiptExamplesHasMore
                    }
                  >
                    {receiptExamplesHasMore
                      ? "Load 3 More Receipts"
                      : "No More Receipts"}
                  </Button>
                </div>
              ) : null}
            </>
          ) : null}

          {receiptDetailError ? (
            <Alert variant="danger">{receiptDetailError}</Alert>
          ) : null}

          {receiptDetail ? (
            <div>
              <div className="fw-semibold mb-2">Full Raw Athena Check JSON</div>
              <pre
                className="bg-light border rounded p-3 mb-3"
                style={{ maxHeight: 260, overflow: "auto" }}
              >
                {JSON.stringify(receiptDetail.rawRows, null, 2)}
              </pre>

              <div className="fw-semibold mb-2">Receipt Breakdown</div>
              <div className="text-muted mb-2">
                {receiptDetail.storeName
                  ? `${receiptDetail.storeName} (#${receiptDetail.storeIdNum})`
                  : `Store #${receiptDetail.storeIdNum}`}{" "}
                · {receiptDetail.businessDate} · {receiptDetail.receiptKey}
                {receiptDetail.orderType ? ` · ${receiptDetail.orderType}` : ""}
              </div>

              <Table responsive hover>
                <thead>
                  <tr>
                    <th>Item ID</th>
                    <th>Button Name</th>
                    <th className="text-end">Qty</th>
                    <th className="text-end">Net Sales</th>
                    <th className="text-end">Avg Price</th>
                  </tr>
                </thead>
                <tbody>
                  {receiptDetail.lines.map((line, index) => (
                    <tr
                      key={`${line.itemId}-${line.buttonNameNorm}-${index}`}
                      className={
                        receiptTargetRow &&
                        line.buttonNameNorm === receiptTargetRow.buttonNameNorm
                          ? "table-primary"
                          : ""
                      }
                    >
                      <td>{line.itemId || "-"}</td>
                      <td>{line.buttonName || line.buttonNameNorm}</td>
                      <td className="text-end">
                        {line.qty.toLocaleString("en-US")}
                      </td>
                      <td className="text-end">
                        {formatCurrencyCents(line.netSalesCents)}
                      </td>
                      <td className="text-end">
                        {formatAveragePrice(line.netSalesCents, line.qty)}
                      </td>
                    </tr>
                  ))}
                  {receiptDetail.lines.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="text-center text-muted py-3">
                        No line items found for this receipt.
                      </td>
                    </tr>
                  ) : null}
                </tbody>
                <tfoot>
                  <tr>
                    <th colSpan={2}>Total</th>
                    <th className="text-end">
                      {receiptDetail.totalQty.toLocaleString("en-US")}
                    </th>
                    <th className="text-end">
                      {formatCurrencyCents(receiptDetail.totalNetSalesCents)}
                    </th>
                    <th className="text-end">
                      {formatAveragePrice(
                        receiptDetail.totalNetSalesCents,
                        receiptDetail.totalQty,
                      )}
                    </th>
                  </tr>
                </tfoot>
              </Table>
            </div>
          ) : null}
        </Modal.Body>
      </Modal>

      {storeDay ? (
        <Row className="mb-4">
          <Col xl={3} md={6} className="mb-3">
            <Card className="custom-card h-100">
              <Card.Body>
                <div className="text-muted fs-12">Qty Sold</div>
                <div className="fw-semibold fs-22">
                  {storeDay.summary.qtySold.toLocaleString("en-US")}
                </div>
              </Card.Body>
            </Card>
          </Col>
          <Col xl={3} md={6} className="mb-3">
            <Card className="custom-card h-100">
              <Card.Body>
                <div className="text-muted fs-12">Sales</div>
                <div className="fw-semibold fs-22">
                  {formatCurrencyCents(storeDay.summary.salesCents)}
                </div>
              </Card.Body>
            </Card>
          </Col>
          <Col xl={3} md={6} className="mb-3">
            <Card className="custom-card h-100">
              <Card.Body>
                <div className="text-muted fs-12">COGS</div>
                <div className="fw-semibold fs-22">
                  {formatCurrencyCents(storeDay.summary.cogsCents)}
                </div>
              </Card.Body>
            </Card>
          </Col>
          <Col xl={3} md={6} className="mb-3">
            <Card className="custom-card h-100">
              <Card.Body>
                <div className="text-muted fs-12">Food Cost %</div>
                <div className="fw-semibold fs-22">
                  {formatPercent(storeDay.summary.foodCostPct)}
                </div>
              </Card.Body>
            </Card>
          </Col>
        </Row>
      ) : null}

      <Row className="mb-4">
        <Col xl={6} className="mb-3">
          <Card className="custom-card h-100">
            <Card.Header>
              <Card.Title className="mb-0">By Store</Card.Title>
            </Card.Header>
            <Card.Body className="p-0">
              <Table className="mb-0" responsive hover>
                <thead>
                  <tr>
                    <th>Store</th>
                    <th className="text-end">Sales</th>
                    <th className="text-end">COGS</th>
                    <th className="text-end">Food Cost %</th>
                  </tr>
                </thead>
                <tbody>
                  {(storeDay?.byStore ?? []).map((row) => (
                    <tr
                      key={row.storeId}
                      className={
                        detailStoreIdNum === row.storeIdNum
                          ? "table-active"
                          : ""
                      }
                    >
                      <td>
                        <button
                          type="button"
                          className="btn btn-link p-0 text-start"
                          onClick={() => onSelectStoreForItems(row.storeIdNum)}
                        >
                          {row.storeName}{" "}
                          <span className="text-muted">#{row.storeIdNum}</span>
                        </button>
                      </td>
                      <td className="text-end">
                        {formatCurrencyCents(row.salesCents)}
                      </td>
                      <td className="text-end">
                        {formatCurrencyCents(row.cogsCents)}
                      </td>
                      <td className="text-end">
                        {formatPercent(row.foodCostPct)}
                      </td>
                    </tr>
                  ))}
                  {(storeDay?.byStore ?? []).length === 0 ? (
                    <tr>
                      <td colSpan={4} className="text-center text-muted py-3">
                        No rows
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </Table>
            </Card.Body>
          </Card>
        </Col>

        <Col xl={6} className="mb-3">
          <Card className="custom-card h-100">
            <Card.Header>
              <Card.Title className="mb-0">By Day</Card.Title>
            </Card.Header>
            <Card.Body className="p-0">
              <Table className="mb-0" responsive hover>
                <thead>
                  <tr>
                    <th>Date</th>
                    <th className="text-end">Sales</th>
                    <th className="text-end">COGS</th>
                    <th className="text-end">Food Cost %</th>
                  </tr>
                </thead>
                <tbody>
                  {(storeDay?.byDay ?? []).map((row) => (
                    <tr key={row.businessDate}>
                      <td>{row.businessDate}</td>
                      <td className="text-end">
                        {formatCurrencyCents(row.salesCents)}
                      </td>
                      <td className="text-end">
                        {formatCurrencyCents(row.cogsCents)}
                      </td>
                      <td className="text-end">
                        {formatPercent(row.foodCostPct)}
                      </td>
                    </tr>
                  ))}
                  {(storeDay?.byDay ?? []).length === 0 ? (
                    <tr>
                      <td colSpan={4} className="text-center text-muted py-3">
                        No rows
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </Table>
            </Card.Body>
          </Card>
        </Col>
      </Row>

      <Card className="custom-card mb-4">
        <Card.Header className="d-flex align-items-center justify-content-between gap-2 flex-wrap">
          <Card.Title className="mb-0">Mapped Item Breakdown</Card.Title>
          <div className="text-muted fs-12">
            Click a store in By Store to load item-level metrics
          </div>
        </Card.Header>
        <Card.Body className="p-0">
          {loadingStoreItems ? (
            <div className="text-center py-4">
              <Spinner animation="border" size="sm" />
              <div className="text-muted mt-2">Loading item breakdown...</div>
            </div>
          ) : (
            <Table className="mb-0" responsive hover>
              <thead>
                <tr>
                  <th>{renderSortHeader("Item", "cogsItemName")}</th>
                  <th>{renderSortHeader("Category", "cogsItemCategory")}</th>
                  <th className="text-end">
                    {renderSortHeader("Qty", "qtySold", "end")}
                  </th>
                  <th className="text-end">
                    {renderSortHeader("Sales", "salesCents", "end")}
                  </th>
                  <th className="text-end">
                    {renderSortHeader("COGS", "cogsCents", "end")}
                  </th>
                  <th className="text-end">
                    {renderSortHeader("Food Cost %", "foodCostPct", "end")}
                  </th>
                  <th className="text-end">
                    {renderSortHeader(
                      "Avg Sale / Unit",
                      "avgSalesCents",
                      "end",
                    )}
                  </th>
                  <th className="text-end">
                    {renderSortHeader("Avg Cost / Unit", "avgCostCents", "end")}
                  </th>
                  <th className="text-end">
                    {renderSortHeader(
                      "Gross Margin",
                      "grossMarginCents",
                      "end",
                    )}
                  </th>
                  <th className="text-end">
                    {renderSortHeader("Margin %", "grossMarginPct", "end")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {sortedStoreItemRows.map((row: CogsStoreItemRow) => (
                  <tr key={`${row.storeId}-${row.cogsItemId}`}>
                    <td>
                      {row.cogsItemName}{" "}
                      <span className="text-muted">#{row.cogsItemId}</span>
                    </td>
                    <td>{row.cogsItemCategory ?? "-"}</td>
                    <td className="text-end">
                      {row.qtySold.toLocaleString("en-US")}
                    </td>
                    <td className="text-end">
                      {formatCurrencyCents(row.salesCents)}
                    </td>
                    <td className="text-end">
                      {formatCurrencyCents(row.cogsCents)}
                    </td>
                    <td className="text-end">
                      {formatPercent(row.foodCostPct)}
                    </td>
                    <td className="text-end">
                      {formatCurrencyFromCentsDecimal(row.avgSalesCents)}
                    </td>
                    <td className="text-end">
                      {formatCurrencyFromCentsDecimal(row.avgCostCents)}
                    </td>
                    <td className="text-end">
                      {formatCurrencyCents(row.grossMarginCents)}
                    </td>
                    <td className="text-end">
                      {formatPercent(row.grossMarginPct)}
                    </td>
                  </tr>
                ))}
                {sortedStoreItemRows.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="text-center text-muted py-3">
                      {detailStoreIdNum
                        ? "No mapped item rows for this store and date range."
                        : "Select a store to see mapped item-level details."}
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </Table>
          )}
        </Card.Body>
      </Card>

      <Card className="custom-card mb-4">
        <Card.Header>
          <Card.Title className="mb-0">Save Cost Version</Card.Title>
        </Card.Header>
        <Card.Body>
          <Form>
            <Row className="g-3">
              <Col md={6}>
                <Form.Label>Store Scope (optional)</Form.Label>
                <Form.Control
                  value={costDraft.storeIdNum}
                  onChange={(e) =>
                    setCostDraft((prev) => ({
                      ...prev,
                      storeIdNum: e.target.value,
                    }))
                  }
                  placeholder="blank = brand default"
                />
              </Col>
              <Col md={6}>
                <Form.Label>COGS Item ID</Form.Label>
                <Form.Control
                  value={costDraft.cogsItemId}
                  onChange={(e) =>
                    setCostDraft((prev) => ({
                      ...prev,
                      cogsItemId: e.target.value,
                    }))
                  }
                  placeholder="required"
                />
              </Col>
              <Col md={6}>
                <Form.Label>Cost (cents)</Form.Label>
                <Form.Control
                  value={costDraft.costCents}
                  onChange={(e) =>
                    setCostDraft((prev) => ({
                      ...prev,
                      costCents: e.target.value,
                    }))
                  }
                  placeholder="e.g. 278"
                />
              </Col>
              <Col md={6}>
                <Form.Label>Effective Start</Form.Label>
                <Form.Control
                  type="date"
                  value={costDraft.effectiveStart}
                  onChange={(e) =>
                    setCostDraft((prev) => ({
                      ...prev,
                      effectiveStart: e.target.value,
                    }))
                  }
                />
              </Col>
              <Col md={6}>
                <Form.Label>Source</Form.Label>
                <Form.Control
                  value={costDraft.source}
                  onChange={(e) =>
                    setCostDraft((prev) => ({
                      ...prev,
                      source: e.target.value,
                    }))
                  }
                  placeholder="manual"
                />
              </Col>
              <Col md={6}>
                <Form.Label>Notes</Form.Label>
                <Form.Control
                  value={costDraft.notes}
                  onChange={(e) =>
                    setCostDraft((prev) => ({
                      ...prev,
                      notes: e.target.value,
                    }))
                  }
                  placeholder="optional"
                />
              </Col>
            </Row>

            <div className="mt-3">
              <Button
                type="button"
                onClick={() => void onSaveCost()}
                disabled={
                  savingCost ||
                  !costDraft.cogsItemId.trim() ||
                  !costDraft.costCents.trim() ||
                  !costDraft.effectiveStart.trim()
                }
              >
                {savingCost ? "Saving..." : "Save Cost Version"}
              </Button>
            </div>
          </Form>
        </Card.Body>
      </Card>
    </Fragment>
  );
}
