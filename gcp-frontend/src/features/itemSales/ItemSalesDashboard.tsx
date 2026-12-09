import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Modal } from "react-bootstrap";
import Seo from "@/shared/layouts-components/seo/seo";
import {
  createItemSalesApi,
  isStaleItemGroupError,
  type CatalogItem,
  type GroupAuditEntry,
  type ItemGroup,
  type ItemSalesStore,
  type ItemSalesSource,
  type ItemSalesBootstrap,
  type ItemSelection,
} from "./api/itemSalesApi";
import {
  addSelection,
  displayDate,
  displayItemId,
  resolvePastedCodes,
  itemKey,
  parsePastedIds,
  rangeDays,
  sameItems,
  sameStores,
  shiftDate,
} from "./utils";
import styles from "./ItemSalesDashboard.module.css";
import { ITEM_SALES_BRANDS, type ItemSalesBrand } from "./brands";

type Notice = { tone: "success" | "warning" | "info"; text: string };
type GroupModal = {
  mode: "create" | "copy" | "edit" | "archive";
  name: string;
  saveStores: boolean;
};
const CSV_COLUMNS = [
  "business_date",
  "store_number",
  "store_name",
  "item_id",
  "item_name",
  "quantity_sold",
  "net_item_sales",
  "data_status",
];
const RUSTY_CSV_COLUMNS = [
  ...CSV_COLUMNS.slice(0, 5),
  "sold_as",
  "parent_item_id",
  ...CSV_COLUMNS.slice(5),
];
const DUNN_CSV_COLUMNS = [
  ...CSV_COLUMNS,
  "quantity_review_checks",
  "net_review_checks",
];
const errorMessage = (error: unknown) =>
  error instanceof Error
    ? error.message
    : "Something went wrong. Please try again.";
const plural = (count: number, word: string) =>
  `${count.toLocaleString()} ${word}${count === 1 ? "" : "s"}`;

function Icon({ name }: { name: string }) {
  return <i className={`ri-${name}`} aria-hidden="true" />;
}

function defaultDates() {
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const end = shiftDate(today, -1);
  return { start: shiftDate(end, -6), end };
}

function timestamp(value: string) {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
        timeZone: "America/Chicago",
        timeZoneName: "short",
      }).format(date)
    : value;
}

export default function ItemSalesDashboard({
  brand,
  availableBrands,
  hasAdminTools,
  onBrandChange,
}: {
  brand: ItemSalesBrand;
  availableBrands: ItemSalesBrand[];
  hasAdminTools: boolean;
  onBrandChange: (brand: ItemSalesBrand) => void;
}) {
  const brandConfig = ITEM_SALES_BRANDS[brand];
  const dunn = brand === "dunn_brothers";
  const [source, setSource] = useState<ItemSalesSource>("plum");
  const bi = dunn && source === "xformity";
  const biSource = bi ? "xformity" : undefined;
  const [switchingSource, setSwitchingSource] = useState(false);
  const [biAvailability, setBiAvailability] = useState<Pick<
    ItemSalesBootstrap,
    "availableFrom" | "availableThrough" | "updatedAt"
  > | null>(null);
  const itemIdLabel = dunn ? "xFormity code" : "POS item ID";
  const idNoun = dunn ? "codes" : "IDs";
  const api = useMemo(() => createItemSalesApi(brand), [brand]);
  const {
    fetchItemSalesBootstrap,
    saveItemGroup,
    archiveItemGroup,
    searchItemSalesCatalog,
    fetchItemGroupAudit,
    downloadItemSalesCsv,
  } = api;
  const [canManageGroups, setCanManageGroups] = useState(false);
  const [canSelectItems, setCanSelectItems] = useState(false);
  const [canExport, setCanExport] = useState(hasAdminTools);
  const [groups, setGroups] = useState<ItemGroup[]>([]);
  const [stores, setStores] = useState<ItemSalesStore[]>([]);
  const [plumThrough, setPlumThrough] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [groupId, setGroupId] = useState<number | null>(null);
  const [items, setItems] = useState<ItemSelection[]>([]);
  const [selectedStores, setSelectedStores] = useState<number[]>([]);
  const [dates, setDates] = useState(defaultDates);
  const [menu, setMenu] = useState<"group" | "stores" | "more" | null>(null);
  const [storeSearch, setStoreSearch] = useState("");
  const [search, setSearch] = useState("");
  const [results, setResults] = useState<CatalogItem[]>([]);
  const [catalogMetadata, setCatalogMetadata] = useState<
    Record<string, CatalogItem>
  >({});
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [pasting, setPasting] = useState(false);
  const [pasteChoices, setPasteChoices] = useState<CatalogItem[]>([]);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [modal, setModal] = useState<GroupModal | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [switchTo, setSwitchTo] = useState<number | null>(null);
  const [conflict, setConflict] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportResult, setExportResult] = useState<Awaited<
    ReturnType<typeof downloadItemSalesCsv>
  > | null>(null);
  const [auditOpen, setAuditOpen] = useState(false);
  const [auditGroupId, setAuditGroupId] = useState<number | undefined>();
  const [auditEntries, setAuditEntries] = useState<GroupAuditEntry[]>([]);
  const [auditCursor, setAuditCursor] = useState<number | null>(null);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [auditRevision, setAuditRevision] = useState(0);
  const mounted = useRef(true);
  const menuTrigger = useRef<HTMLButtonElement | null>(null);
  const auditRequest = useRef(0);
  const loadRequest = useRef(0);

  const group = groups.find((entry) => entry.id === groupId) ?? null;
  const allowedStoreIds = useMemo(
    () => new Set(stores.map((store) => store.id)),
    [stores],
  );
  const visibleDefaults =
    group?.defaultStoreIds.filter((id) => allowedStoreIds.has(id)) ?? [];
  const hiddenDefaults =
    group?.defaultStoreIds.filter((id) => !allowedStoreIds.has(id)) ?? [];
  const dirty =
    canManageGroups &&
    (group
      ? !sameItems(items, group.items) ||
        (group.defaultStoreIds.length > 0 &&
          !sameStores(selectedStores, visibleDefaults))
      : items.length > 0);
  const dayCount = rangeDays(dates.start, dates.end);
  const availableThrough = bi
    ? (biAvailability?.availableThrough ?? null)
    : plumThrough;
  const busy = saving || exporting || loading || pasting || switchingSource;
  const selectedKeys = new Set(items.map(itemKey));
  const pendingItems = items.filter((item) => !item.buttonNames.length).length;
  const storeLabel =
    selectedStores.length === 0
      ? "Select stores"
      : selectedStores.length === stores.length
        ? `All stores (${stores.length})`
        : selectedStores.length === 1
          ? `#${selectedStores[0]} ${stores.find((store) => store.id === selectedStores[0])?.name ?? ""}`
          : plural(selectedStores.length, "store");

  const rememberCatalog = useCallback((entries: CatalogItem[]) => {
    setCatalogMetadata((current) => {
      const next = { ...current };
      for (const entry of entries) next[itemKey(entry)] = entry;
      return next;
    });
  }, []);

  const load = useCallback(async () => {
    const requestId = ++loadRequest.current;
    setLoading(true);
    setLoadError(null);
    try {
      const response = await fetchItemSalesBootstrap();
      if (!mounted.current || requestId !== loadRequest.current) return;
      const groupAccess = response.canManageGroups ?? hasAdminTools;
      setCanManageGroups(groupAccess);
      setCanSelectItems(
        dunn ? (response.canSearchCatalog ?? groupAccess) : groupAccess,
      );
      setGroups(response.groups);
      if (dunn) {
        setItems([]);
        setGroupId(null);
        setSearch("");
        setPasteText("");
        setPasteOpen(false);
        setNotice(null);
        setExportResult(null);
      }
      setCanExport(
        dunn
          ? (response.canExport ?? hasAdminTools)
          : hasAdminTools || response.canExport === true,
      );
      setStores(response.stores);
      setSelectedStores(response.stores.map((store) => store.id));
      setPlumThrough(response.availableThrough);
      if (response.availableThrough)
        setDates({
          start: shiftDate(response.availableThrough, -6),
          end: response.availableThrough,
        });
    } catch (reason) {
      if (mounted.current && requestId === loadRequest.current)
        setLoadError(errorMessage(reason));
    } finally {
      if (mounted.current && requestId === loadRequest.current)
        setLoading(false);
    }
  }, [dunn, fetchItemSalesBootstrap, hasAdminTools]);

  useEffect(() => {
    mounted.current = true;
    void load();
    return () => {
      mounted.current = false;
      api.cancelPendingRequests();
      auditRequest.current += 1;
      loadRequest.current += 1;
    };
  }, [load, api]);

  useEffect(() => {
    if (!menu) return;
    const outside = (event: MouseEvent) => {
      if (
        !(event.target instanceof Element) ||
        !event.target.closest("[data-item-sales-menu]")
      )
        setMenu(null);
    };
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenu(null);
        menuTrigger.current?.focus();
      }
    };
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", keyboard);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("keydown", keyboard);
    };
  }, [menu]);

  useEffect(() => {
    if (!dirty) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [dirty]);

  const storesKey = selectedStores
    .slice()
    .sort((a, b) => a - b)
    .join(",");
  useEffect(() => {
    setCatalogMetadata({});
    setPasteChoices([]);
  }, [storesKey, source]);
  useEffect(() => {
    const controller = new AbortController();
    const query = search.trim();
    setSearchError(null);
    setResults([]);
    setTruncated(false);
    if (!canSelectItems || query.length < 2 || !storesKey) {
      setSearching(false);
      return;
    }
    setSearching(true);
    const timer = window.setTimeout(() => {
      void searchItemSalesCatalog(
        {
          storeIds: storesKey.split(",").map(Number),
          search: query,
          source: biSource,
          codeSystem: dunn ? "xformity" : undefined,
        },
        controller.signal,
      )
        .then((response) => {
          if (controller.signal.aborted) return;
          const matches = dunn
            ? response.items.filter((item) => item.itemId.startsWith("xf:"))
            : response.items;
          setResults(matches);
          rememberCatalog(matches);
          setTruncated(response.truncated);
        })
        .catch((reason: unknown) => {
          if (!controller.signal.aborted) setSearchError(errorMessage(reason));
        })
        .finally(() => {
          if (!controller.signal.aborted) setSearching(false);
        });
    }, 450);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    canSelectItems,
    dunn,
    search,
    biSource,
    storesKey,
    rememberCatalog,
    searchItemSalesCatalog,
  ]);

  // Fetch last-sold metadata for saved selections without changing their saved identity.
  const itemIdsKey = [...new Set(items.map((item) => item.itemId))]
    .sort()
    .join(",");
  useEffect(() => {
    if (!canSelectItems || !itemIdsKey || !storesKey) return;
    const controller = new AbortController();
    const storeIds = storesKey.split(",").map(Number);
    const ids = itemIdsKey.split(",");
    const codes = dunn
      ? ids.filter((id) => id.startsWith("xf:")).map((id) => id.slice(3))
      : ids;
    if (!codes.length) return;
    void searchItemSalesCatalog(
      {
        storeIds,
        ids: codes,
        codeSystem: dunn ? "xformity" : undefined,
        source: biSource,
      },
      controller.signal,
    )
      .then((response) => {
        if (!controller.signal.aborted) rememberCatalog(response.items);
      })
      .catch(() => {
        /* Last-seen dates are optional; export still validates the source. */
      });
    return () => controller.abort();
  }, [
    canSelectItems,
    dunn,
    itemIdsKey,
    biSource,
    storesKey,
    rememberCatalog,
    searchItemSalesCatalog,
  ]);

  const loadAudit = useCallback(
    async (cursor?: number) => {
      if (!hasAdminTools) return;
      const requestId = ++auditRequest.current;
      setAuditLoading(true);
      setAuditError(null);
      if (!cursor) setAuditEntries([]);
      try {
        const response = await fetchItemGroupAudit(auditGroupId, cursor);
        if (requestId !== auditRequest.current) return;
        setAuditEntries((current) =>
          cursor ? [...current, ...response.entries] : response.entries,
        );
        setAuditCursor(response.nextCursor);
      } catch (reason) {
        if (requestId === auditRequest.current)
          setAuditError(errorMessage(reason));
      } finally {
        if (requestId === auditRequest.current) setAuditLoading(false);
      }
    },
    [auditGroupId, fetchItemGroupAudit, hasAdminTools],
  );

  useEffect(() => {
    if (auditOpen) void loadAudit();
  }, [auditOpen, auditRevision, loadAudit]);

  const changed = () => {
    setExportResult(null);
    setError(null);
  };
  const switchSource = async (next: ItemSalesSource) => {
    if (busy || next === source) return;
    setSwitchingSource(true);
    setError(null);
    setMenu(null);
    try {
      if (next === "xformity") {
        const response = await fetchItemSalesBootstrap(next);
        setBiAvailability(response);
      } else if (
        canSelectItems &&
        items.length &&
        (!group || !sameItems(items, group.items))
      ) {
        // A BI product may use a different display name or have no Plum mapping.
        const { items: matches } = await searchItemSalesCatalog({
          storeIds: selectedStores.length
            ? selectedStores
            : stores.map((store) => store.id),
          ids: items.map((item) => displayItemId(item.itemId, true)),
          codeSystem: "xformity",
        });
        const byId = new Map(matches.map((item) => [item.itemId, item]));
        setItems(
          items.map((item) => {
            const match = byId.get(item.itemId);
            return match && match.mappingStatus !== "unmapped"
              ? {
                  itemId: item.itemId,
                  itemName: match.itemName,
                  buttonNames: match.buttonNames,
                }
              : { ...item, buttonNames: [] };
          }),
        );
      }
      setSource(next);
      setResults([]);
      setCatalogMetadata({});
      setPasteChoices([]);
      setExportResult(null);
      setNotice(null);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setSwitchingSource(false);
    }
  };
  const toggleMenu = (kind: typeof menu, trigger: HTMLButtonElement) => {
    menuTrigger.current = trigger;
    setMenu((current) => (current === kind ? null : kind));
    setStoreSearch("");
  };

  const applyGroup = (next: ItemGroup | null) => {
    setGroupId(next?.id ?? null);
    setMenu(null);
    setSwitchTo(null);
    setError(null);
    setConflict(false);
    setNotice(null);
    setPasteChoices([]);
    setSearch("");
    setExportResult(null);
    if (!next) return;
    setItems(next.items);
    if (next.defaultStoreIds.length) {
      const permitted = next.defaultStoreIds.filter((id) =>
        allowedStoreIds.has(id),
      );
      setSelectedStores(permitted);
      const inaccessible = next.defaultStoreIds.length - permitted.length;
      setNotice(
        inaccessible
          ? {
              tone: "warning",
              text: `Loaded ${plural(permitted.length, "default store")}. ${plural(inaccessible, "default store")} ${inaccessible === 1 ? "is" : "are"} outside your access and won't be exported. Their saved defaults will be preserved.`,
            }
          : {
              tone: "info",
              text: `Loaded ${plural(permitted.length, "default store")}.`,
            },
      );
    }
  };

  const selectGroup = (id: number | null) => {
    if (id === groupId) {
      setMenu(null);
      return;
    }
    if (id != null && dirty) {
      setSwitchTo(id);
      setMenu(null);
      return;
    }
    applyGroup(groups.find((entry) => entry.id === id) ?? null);
  };

  const addItem = (item: ItemSelection) => {
    setItems((current) =>
      addSelection(current, {
        itemId: item.itemId,
        itemName: item.itemName,
        buttonNames: item.buttonNames,
      }),
    );
    setPasteChoices((current) =>
      current.filter((entry) => entry.itemId !== item.itemId),
    );
    changed();
  };

  const addPasted = async () => {
    const parsed = parsePastedIds(pasteText, dunn);
    const existingIds = new Set(items.map((item) => item.itemId));
    const newIds = parsed.ids.filter(
      (id) => !existingIds.has(dunn ? `xf:${id}` : id),
    );
    if (!selectedStores.length) {
      setNotice({
        tone: "warning",
        text: `Select stores before looking up ${idNoun}.`,
      });
      return;
    }
    if (!newIds.length) {
      setNotice({
        tone: "warning",
        text: parsed.invalid.length
          ? `Check these ${idNoun}: ${parsed.invalid.join(", ")}.`
          : `Those ${idNoun} are already selected.`,
      });
      return;
    }
    if (items.length + newIds.length > 250) {
      setNotice({
        tone: "warning",
        text: "Select up to 250 items per export.",
      });
      return;
    }
    setPasting(true);
    setError(null);
    try {
      const response = await searchItemSalesCatalog({
        storeIds: selectedStores,
        ids: newIds,
        source: biSource,
        codeSystem: dunn ? "xformity" : undefined,
      });
      rememberCatalog(response.items);
      const additions: ItemSelection[] = [];
      const choices: CatalogItem[] = [];
      let unavailable: string[] = [];
      if (dunn) {
        const resolved = resolvePastedCodes(newIds, response.items);
        additions.push(...resolved.additions);
        if (bi) {
          additions.push(
            ...resolved.unavailable.map((code) => ({
              itemId: `xf:${code}`,
              itemName: `Item ${code}`,
              buttonNames: [],
            })),
          );
        } else {
          unavailable = resolved.unavailable;
        }
      } else {
        for (const id of newIds) {
          const matches = response.items.filter((entry) => entry.itemId === id);
          if (matches.length === 1) additions.push(matches[0]);
          else if (matches.length > 1) choices.push(...matches);
          else if (!response.truncated)
            additions.push({
              itemId: id,
              itemName: `Item ${id}`,
              buttonNames: [],
            });
        }
      }
      setItems((current) => additions.reduce(addSelection, current));
      setPasteChoices(choices);
      const remaining = [...unavailable, ...parsed.invalid];
      setPasteText(remaining.join("\n"));
      setPasteOpen(remaining.length > 0);
      const pending = additions.filter(
        (entry) => !entry.buttonNames.length,
      ).length;
      const duplicateCount =
        parsed.duplicates + parsed.ids.length - newIds.length;
      setNotice({
        tone:
          choices.length ||
          unavailable.length ||
          pending ||
          parsed.invalid.length ||
          response.truncated
            ? "warning"
            : "success",
        text: [
          `Added ${plural(additions.length, "item")}.`,
          unavailable.length
            ? `No xFormity mapping for ${unavailable.join(", ")}.`
            : "",
          choices.length
            ? "Some IDs have several names. Choose the matching items below."
            : "",
          pending
            ? bi
              ? `${plural(pending, "code")} added for future BI reports.`
              : `${plural(pending, "ID")} not seen yet; their values will stay blank until a sales item is selected.`
            : "",
          duplicateCount
            ? `Skipped ${plural(duplicateCount, "duplicate")}.`
            : "",
          parsed.invalid.length
            ? `Check these ${idNoun}: ${parsed.invalid.join(", ")}.`
            : "",
          response.truncated
            ? "Not all matches could be returned. Look up a smaller list."
            : "",
        ]
          .filter(Boolean)
          .join(" "),
      });
      changed();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setPasting(false);
    }
  };

  const openModal = (mode: GroupModal["mode"]) => {
    setModal({
      mode,
      name:
        mode === "copy"
          ? `${group?.name ?? "Item group"} (copy)`
          : mode === "create"
            ? ""
            : (group?.name ?? ""),
      saveStores: mode !== "create" && Boolean(group?.defaultStoreIds.length),
    });
    setModalError(null);
    setMenu(null);
  };

  const persist = async (options?: GroupModal) => {
    const mode = options?.mode ?? "edit";
    if (!canManageGroups || (mode === "archive" && !hasAdminTools)) return;
    const name = (options?.name ?? group?.name ?? "").trim();
    if (mode !== "archive" && !name) {
      setModalError("Give the group a name.");
      return;
    }
    if (mode !== "archive" && !items.length) {
      setModalError("Add at least one item to save the group.");
      return;
    }
    setSaving(true);
    setModalError(null);
    setError(null);
    try {
      if (mode === "archive" && group) {
        await archiveItemGroup(group.id, group.version);
        setGroups((current) =>
          current.filter((entry) => entry.id !== group.id),
        );
        setGroupId(null);
        if (auditGroupId === group.id) setAuditGroupId(undefined);
        setNotice({
          tone: "success",
          text: `Archived “${group.name}”. Your selected items are still here, and its history is saved below.`,
        });
      } else {
        const existing = mode === "edit" ? group : null;
        const saveStores =
          options?.saveStores ?? Boolean(existing?.defaultStoreIds.length);
        const defaults = saveStores
          ? [
              ...new Set([
                ...selectedStores,
                ...(existing ? hiddenDefaults : []),
              ]),
            ].sort((a, b) => a - b)
          : [];
        const saved = await saveItemGroup(
          {
            name,
            items,
            defaultStoreIds: defaults,
            ...(existing ? { version: existing.version } : {}),
          },
          existing?.id,
          biSource,
        );
        setGroups((current) =>
          [...current.filter((entry) => entry.id !== saved.id), saved].sort(
            (a, b) => a.name.localeCompare(b.name),
          ),
        );
        setGroupId(saved.id);
        setItems(saved.items);
        setNotice({
          tone: "success",
          text: `Saved “${saved.name}”.`,
        });
      }
      setModal(null);
      setConflict(false);
      setAuditRevision((value) => value + 1);
    } catch (reason) {
      if (isStaleItemGroupError(reason)) {
        setConflict(true);
        setModal(null);
        setError(
          "Someone changed this group while you were editing. Your changes are still here. Save as a copy, or reload the saved group before editing it again.",
        );
      } else if (options) setModalError(errorMessage(reason));
      else setError(errorMessage(reason));
    } finally {
      setSaving(false);
    }
  };

  const reloadGroup = async () => {
    if (!groupId) return;
    setSaving(true);
    try {
      const response = await fetchItemSalesBootstrap();
      setGroups(response.groups);
      const updated = response.groups.find((entry) => entry.id === groupId);
      if (updated) applyGroup(updated);
      else {
        setGroupId(null);
        setConflict(false);
        setError(
          "This group has been archived. Your selected items are still here; you can save them as a new group.",
        );
      }
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setSaving(false);
    }
  };

  const runExport = async () => {
    if (!canExport || (!canSelectItems && !group)) return;
    if (!dayCount) {
      setError(
        "Choose a valid start and end date, with the start on or before the end.",
      );
      return;
    }
    if (dates.start < brandConfig.minDate) {
      setError(
        `${brandConfig.label} item exports begin on ${displayDate(brandConfig.minDate)}.`,
      );
      return;
    }
    if (dayCount > 366) {
      setError("Choose a date range of one year or less.");
      return;
    }
    if (!selectedStores.length || !items.length) {
      setError("Select at least one store and one item.");
      return;
    }
    setExporting(true);
    setError(null);
    setExportResult(null);
    setMenu(null);
    try {
      const savedGroup = group && {
        groupId: group.id,
        groupVersion: group.version,
      };
      const useSavedItems =
        group && (!canSelectItems || sameItems(items, group.items));
      const selection = dunn
        ? savedGroup && useSavedItems
          ? savedGroup
          : { items }
        : hasAdminTools
          ? { ...savedGroup, items }
          : savedGroup && useSavedItems
            ? savedGroup
            : { items };
      const result = await downloadItemSalesCsv({
        startDate: dates.start,
        endDate: dates.end,
        storeIds: selectedStores,
        source: biSource,
        ...selection,
      });
      setExportResult(result);
      if (!bi && result.availableThrough)
        setPlumThrough(result.availableThrough);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setExporting(false);
    }
  };

  const resultList = (entries: CatalogItem[], title?: string) => (
    <div className={styles.results} aria-live="polite">
      {title && <div className={styles.resultHeading}>{title}</div>}
      {entries.map((item) => {
        const selected = selectedKeys.has(itemKey(item));
        const unmapped = item.mappingStatus === "unmapped";
        const mappedCode = item.itemId.startsWith("xf:");
        const sameIdNames =
          entries.filter((entry) => entry.itemId === item.itemId).length > 1;
        return (
          <div key={itemKey(item)} className={styles.result}>
            <code className={styles.idChip}>
              {displayItemId(item.itemId, dunn)}
            </code>
            <div className={styles.resultMain}>
              <strong>{item.itemName}</strong>
              <span className={styles.resultMeta}>
                {unmapped
                  ? "No sales mapping"
                  : item.lastSeen
                    ? `${mappedCode && !bi ? "Source last seen" : "Last sold"} ${displayDate(item.lastSeen)}`
                    : mappedCode
                      ? "Source has not been observed in selected stores"
                      : "Not seen in sales yet"}
                {sameIdNames && (
                  <span className={styles.amberBadge}>Multiple names</span>
                )}
              </span>
            </div>
            <button
              type="button"
              className={`${styles.button} ${styles.greenButton}`}
              disabled={unmapped || selected || items.length >= 250 || busy}
              onClick={() => addItem(item)}
              aria-label={`${selected ? "Selected" : "Add"} ${item.itemName}, item ${displayItemId(item.itemId, dunn)}`}
            >
              {selected ? "Added" : "Add"}
            </button>
          </div>
        );
      })}
    </div>
  );

  return (
    <>
      <Seo title="Item Sales" />
      <main className={styles.page}>
        <header className={styles.pageHead}>
          <div>
            <div className={styles.titleRow}>
              <h1>Item Sales</h1>
              <span className={styles.amberBadge}>Beta</span>
            </div>
            <p>Export daily item quantities and sales by store.</p>
          </div>
          <div className={styles.headerControls}>
            <label className={styles.brandPicker}>
              <span className={styles.label}>Brand</span>
              <select
                className={`${styles.input} ${styles.brandSelect}`}
                value={brand}
                disabled={busy || availableBrands.length < 2}
                onChange={(event) => {
                  const nextBrand = availableBrands.find(
                    (value) => value === event.target.value,
                  );
                  if (!nextBrand || nextBrand === brand) return;
                  if (
                    dirty &&
                    !window.confirm(
                      `Switch to ${ITEM_SALES_BRANDS[nextBrand].label} and discard your unsaved changes?`,
                    )
                  )
                    return;
                  onBrandChange(nextBrand);
                }}
              >
                {availableBrands.map((value) => (
                  <option key={value} value={value}>
                    {ITEM_SALES_BRANDS[value].label}
                  </option>
                ))}
              </select>
            </label>
            {dunn && (
              <fieldset
                className={styles.sourcePicker}
                disabled={busy || Boolean(loadError)}
              >
                <legend className={styles.label}>Sales source</legend>
                <div className={styles.sourceOptions}>
                  {(["plum", "xformity"] as const).map((value) => (
                    <label key={value}>
                      <input
                        type="radio"
                        name="item-sales-source"
                        value={value}
                        checked={source === value}
                        onChange={() => void switchSource(value)}
                      />
                      <span>{value === "plum" ? "Plum" : "BI Tool"}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
          </div>
        </header>
        {loadError ? (
          <div className={`${styles.alert} ${styles.danger}`} role="alert">
            <span>{loadError}</span>
            <button
              type="button"
              className={styles.button}
              onClick={() => void load()}
            >
              Try again
            </button>
          </div>
        ) : null}
        {loading ? (
          <div className={styles.loading} role="status">
            <span className={styles.spinner} />
            Loading item groups and stores…
          </div>
        ) : null}
        <fieldset
          className={styles.pageFields}
          disabled={busy || Boolean(loadError)}
        >
          <section
            className={`${styles.card} ${styles.cardPad}`}
            aria-label="Report controls"
          >
            <div className={styles.controls}>
              <div
                className={`${styles.field} ${styles.groupField}`}
                data-item-sales-menu
              >
                <span className={styles.label} id="item-group-label">
                  Saved item group
                </span>
                <button
                  type="button"
                  className={styles.pillSelect}
                  aria-labelledby="item-group-label item-group-value"
                  aria-expanded={menu === "group"}
                  aria-controls="item-group-menu"
                  onClick={(event) => toggleMenu("group", event.currentTarget)}
                >
                  <span id="item-group-value">
                    {group?.name ??
                      (canManageGroups ? "No saved group" : "Choose a group")}
                  </span>
                  <Icon name="arrow-down-s-line" />
                </button>
                {menu === "group" && (
                  <div id="item-group-menu" className={styles.menu}>
                    {canManageGroups && (
                      <button
                        type="button"
                        className={styles.menuItem}
                        aria-pressed={!group}
                        onClick={() => selectGroup(null)}
                      >
                        <span>
                          No saved group<small>Keep the current items</small>
                        </span>
                        {!group && <Icon name="check-line" />}
                      </button>
                    )}
                    {groups.map((entry) => (
                      <button
                        type="button"
                        key={entry.id}
                        className={styles.menuItem}
                        aria-pressed={groupId === entry.id}
                        onClick={() => selectGroup(entry.id)}
                      >
                        <span>
                          {entry.name}
                          <small>
                            {plural(entry.items.length, "item")} · Shared
                            {entry.defaultStoreIds.length
                              ? " · default stores"
                              : ""}
                          </small>
                        </span>
                        {groupId === entry.id && <Icon name="check-line" />}
                      </button>
                    ))}
                    {!groups.length && (
                      <p className={styles.emptyMenu}>
                        Your saved groups will appear here.
                      </p>
                    )}
                  </div>
                )}
              </div>
              <label className={`${styles.field} ${styles.dateField}`}>
                <span className={styles.label}>Start date</span>
                <input
                  className={styles.input}
                  type="date"
                  min={brandConfig.minDate}
                  value={dates.start}
                  onChange={(event) => {
                    setDates((current) => ({
                      ...current,
                      start: event.target.value,
                    }));
                    changed();
                  }}
                />
              </label>
              <label className={`${styles.field} ${styles.dateField}`}>
                <span className={styles.label}>End date</span>
                <input
                  className={styles.input}
                  type="date"
                  min={brandConfig.minDate}
                  value={dates.end}
                  onChange={(event) => {
                    setDates((current) => ({
                      ...current,
                      end: event.target.value,
                    }));
                    changed();
                  }}
                />
              </label>
              <div
                className={`${styles.field} ${styles.storesField}`}
                data-item-sales-menu
              >
                <span className={styles.label} id="item-stores-label">
                  Stores
                </span>
                <button
                  type="button"
                  className={styles.pillSelect}
                  aria-labelledby="item-stores-label item-stores-value"
                  aria-expanded={menu === "stores"}
                  aria-controls="item-stores-menu"
                  onClick={(event) => toggleMenu("stores", event.currentTarget)}
                >
                  <span id="item-stores-value">{storeLabel}</span>
                  <Icon name="arrow-down-s-line" />
                </button>
                {menu === "stores" && (
                  <div
                    id="item-stores-menu"
                    className={`${styles.menu} ${styles.storeMenu}`}
                  >
                    <label className={styles.storeSearch}>
                      <span className={styles.srOnly}>Search stores</span>
                      <input
                        autoFocus
                        className={styles.input}
                        type="search"
                        placeholder="Search store name or number"
                        value={storeSearch}
                        onChange={(event) => setStoreSearch(event.target.value)}
                      />
                    </label>
                    <div className={styles.storeActions}>
                      <span>
                        {selectedStores.length} of {stores.length} selected
                      </span>
                      <button
                        type="button"
                        className={styles.linkButton}
                        onClick={() => {
                          setSelectedStores(stores.map((store) => store.id));
                          changed();
                        }}
                      >
                        Select all
                      </button>
                      <button
                        type="button"
                        className={styles.linkButton}
                        onClick={() => {
                          setSelectedStores([]);
                          changed();
                        }}
                      >
                        Clear
                      </button>
                    </div>
                    <div
                      className={styles.storeList}
                      role="group"
                      aria-label="Stores"
                    >
                      {stores
                        .filter((store) =>
                          `${store.id} ${store.name}`
                            .toLowerCase()
                            .includes(storeSearch.toLowerCase().trim()),
                        )
                        .map((store) => (
                          <label className={styles.storeOption} key={store.id}>
                            <input
                              type="checkbox"
                              checked={selectedStores.includes(store.id)}
                              onChange={(event) => {
                                setSelectedStores((current) =>
                                  event.target.checked
                                    ? [...current, store.id].sort(
                                        (a, b) => a - b,
                                      )
                                    : current.filter((id) => id !== store.id),
                                );
                                changed();
                              }}
                            />
                            <strong>#{store.id}</strong>
                            <span>{store.name}</span>
                          </label>
                        ))}
                      {!stores.length && (
                        <span className={styles.emptyMenu}>
                          No {brandConfig.label} stores are assigned to your
                          account.
                        </span>
                      )}
                    </div>
                  </div>
                )}
              </div>
              {canExport && (
                <div className={`${styles.field} ${styles.exportField}`}>
                  <button
                    type="button"
                    className={styles.primaryButton}
                    onClick={() => void runExport()}
                    disabled={
                      !selectedStores.length ||
                      !items.length ||
                      (!canSelectItems && !group)
                    }
                  >
                    <Icon name="download-2-line" />
                    {exporting ? "Exporting…" : "Export CSV"}
                  </button>
                </div>
              )}
            </div>
            {error && (
              <div
                className={`${styles.alert} ${styles.danger} ${styles.controlAlert}`}
                role="alert"
              >
                <span>{error}</span>
              </div>
            )}
            {conflict && (
              <div className={styles.conflictActions}>
                <button
                  type="button"
                  className={styles.button}
                  onClick={() => openModal("copy")}
                >
                  Save as copy
                </button>
                <button
                  type="button"
                  className={styles.button}
                  onClick={() => {
                    if (
                      window.confirm(
                        "Discard your unsaved changes and load the latest saved group?",
                      )
                    )
                      void reloadGroup();
                  }}
                >
                  Reload saved group
                </button>
              </div>
            )}
          </section>
          <div className={styles.split}>
            <section
              className={`${styles.card} ${styles.itemsCard}`}
              aria-labelledby="selected-items-title"
            >
              <header className={styles.cardHead}>
                <div className={styles.headingStack}>
                  <div className={styles.inline}>
                    <h2 id="selected-items-title">Selected items</h2>
                    <span className={styles.count}>{items.length}</span>
                    {group && dirty && (
                      <span className={styles.amberBadge}>Unsaved changes</span>
                    )}
                  </div>
                  <span className={styles.caption}>
                    {group
                      ? `From “${group.name}” · Shared group`
                      : items.length
                        ? "Not saved as a group"
                        : canManageGroups
                          ? "Pick a saved group or add items below"
                          : "Pick a saved group"}
                  </span>
                </div>
                {canManageGroups && (
                  <div className={styles.toolbar}>
                    <button
                      type="button"
                      className={styles.button}
                      disabled={!items.length}
                      onClick={() => openModal("create")}
                    >
                      <Icon name="add-line" />
                      New group
                    </button>
                    {group && (
                      <>
                        <button
                          type="button"
                          className={styles.button}
                          disabled={!items.length}
                          onClick={() => openModal("copy")}
                        >
                          Save as copy
                        </button>
                        <button
                          type="button"
                          className={`${styles.button} ${styles.greenButton}`}
                          disabled={!dirty || !items.length || conflict}
                          onClick={() => void persist()}
                        >
                          {saving ? "Saving…" : "Save changes"}
                        </button>
                        <div className={styles.moreWrap} data-item-sales-menu>
                          <button
                            type="button"
                            className={`${styles.button} ${styles.iconButton}`}
                            aria-label="More group options"
                            aria-expanded={menu === "more"}
                            onClick={(event) =>
                              toggleMenu("more", event.currentTarget)
                            }
                          >
                            <Icon name="more-2-fill" />
                          </button>
                          {menu === "more" && (
                            <div
                              className={`${styles.menu} ${styles.moreMenu}`}
                            >
                              <button
                                type="button"
                                className={styles.menuItem}
                                onClick={() => openModal("edit")}
                              >
                                Rename or change default stores…
                              </button>
                              {hasAdminTools && (
                                <button
                                  type="button"
                                  className={`${styles.menuItem} ${styles.dangerText}`}
                                  onClick={() => openModal("archive")}
                                >
                                  Archive group…
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                )}
              </header>
              <div className={`${styles.cardPad} ${styles.stack}`}>
                {canSelectItems && (
                  <div className={styles.searchBar}>
                    <label className={styles.search}>
                      <span className={styles.srOnly}>
                        Search products by name or {itemIdLabel}
                      </span>
                      <Icon name="search-line" />
                      <input
                        className={styles.input}
                        type="search"
                        autoComplete="off"
                        placeholder={`Search by product name or ${itemIdLabel}`}
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                      />
                    </label>
                    <button
                      type="button"
                      className={`${styles.button} ${styles.tallButton}`}
                      aria-expanded={pasteOpen}
                      onClick={() => {
                        setPasteOpen((value) => !value);
                        setPasteText("");
                      }}
                    >
                      <Icon name="clipboard-line" />
                      {dunn ? "Paste codes" : "Paste IDs"}
                    </button>
                  </div>
                )}
                {canSelectItems && pasteOpen && (
                  <div className={styles.pasteBox}>
                    <label className={styles.label} htmlFor="pasted-item-ids">
                      {dunn ? "Paste xFormity product codes" : "Paste item IDs"}
                    </label>
                    <textarea
                      autoFocus
                      id="pasted-item-ids"
                      className={styles.input}
                      rows={3}
                      value={pasteText}
                      placeholder={`Separate ${idNoun} with commas, spaces, or new lines`}
                      onChange={(event) => setPasteText(event.target.value)}
                    />
                    <span className={styles.caption}>
                      {bi
                        ? "Codes can be saved before their first BI sale."
                        : dunn
                          ? "Only codes with a mapping can be added."
                          : "Duplicates are skipped. IDs with several names need a selection."}
                    </span>
                    <div className={styles.toolbar}>
                      <button
                        type="button"
                        className={`${styles.button} ${styles.solidButton}`}
                        disabled={pasting || !pasteText.trim()}
                        onClick={() => void addPasted()}
                      >
                        {pasting
                          ? "Looking up…"
                          : dunn
                            ? "Add codes"
                            : "Add IDs"}
                      </button>
                      <button
                        type="button"
                        className={styles.button}
                        onClick={() => setPasteOpen(false)}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
                {search.trim().length === 1 && (
                  <span className={styles.caption}>
                    Type at least 2 characters to search.
                  </span>
                )}
                {search.trim().length >= 2 && !selectedStores.length && (
                  <span className={styles.caption}>
                    Select stores to search their items.
                  </span>
                )}
                {searching && (
                  <span className={styles.caption} role="status">
                    Searching items…
                  </span>
                )}
                {searchError && (
                  <div
                    className={`${styles.alert} ${styles.danger}`}
                    role="alert"
                  >
                    {searchError}
                  </div>
                )}
                {results.length > 0 && resultList(results)}
                {truncated && (
                  <span className={styles.caption}>
                    More matches are available. Narrow your search to find a
                    specific item.
                  </span>
                )}
                {search.trim().length >= 2 &&
                  selectedStores.length > 0 &&
                  !searching &&
                  !searchError &&
                  !results.length && (
                    <span className={styles.caption}>
                      {dunn
                        ? "No xFormity product found for this name or code."
                        : "No matching items. New IDs can still be added with Paste IDs."}
                    </span>
                  )}
                {pasteChoices.length > 0 &&
                  resultList(
                    pasteChoices,
                    "Choose the matching item for each ID",
                  )}
                {notice && (
                  <div
                    className={`${styles.alert} ${styles[notice.tone]}`}
                    role="status"
                  >
                    <span>{notice.text}</span>
                    <button
                      type="button"
                      className={styles.dismissButton}
                      aria-label="Dismiss message"
                      onClick={() => setNotice(null)}
                    >
                      <Icon name="close-line" />
                    </button>
                  </div>
                )}
                {!items.length ? (
                  <div className={styles.emptyState}>
                    <Icon name="shopping-bag-line" />
                    <strong>No items selected yet</strong>
                    <span>
                      {canSelectItems
                        ? `Search for a product, paste ${dunn ? "xFormity codes" : "item IDs"}, or choose a saved item group.`
                        : "Choose a saved item group to see its items."}
                    </span>
                  </div>
                ) : (
                  <>
                    <div className={styles.tableWrap}>
                      <table className={styles.itemsTable}>
                        <thead>
                          <tr>
                            <th>{dunn ? "xFormity code" : "Item ID"}</th>
                            <th>Name</th>
                            {canSelectItems && (
                              <th className={styles.lastSold}>
                                {dunn && !bi ? "Source last seen" : "Last sold"}
                              </th>
                            )}
                            {canSelectItems && (
                              <th>
                                <span className={styles.srOnly}>Actions</span>
                              </th>
                            )}
                          </tr>
                        </thead>
                        <tbody>
                          {items.map((item) => {
                            const metadata =
                              catalogMetadata[bi ? item.itemId : itemKey(item)];
                            const sameNameIds = items
                              .filter(
                                (entry) =>
                                  entry.itemName === item.itemName &&
                                  entry.itemId !== item.itemId,
                              )
                              .map((entry) =>
                                displayItemId(entry.itemId, dunn),
                              );
                            const resolvedOptions =
                              !dunn && !item.buttonNames.length
                                ? Object.values(catalogMetadata).filter(
                                    (entry) =>
                                      entry.itemId === item.itemId &&
                                      entry.buttonNames.length > 0 &&
                                      entry.mappingStatus !== "unmapped",
                                  )
                                : [];
                            return (
                              <tr key={itemKey(item)}>
                                <td>
                                  <code className={styles.idChip}>
                                    {displayItemId(item.itemId, dunn)}
                                  </code>
                                </td>
                                <td>
                                  <div className={styles.itemName}>
                                    <strong>
                                      {bi
                                        ? (metadata?.itemName ?? item.itemName)
                                        : item.itemName}
                                    </strong>
                                    {!bi && !item.buttonNames.length && (
                                      <span className={styles.blueNote}>
                                        {resolvedOptions.length
                                          ? "Now found in sales. Choose a match to include its values."
                                          : "Not seen in sales yet. Values stay blank until a sales item is selected."}
                                      </span>
                                    )}
                                    {resolvedOptions.map((entry) => (
                                      <button
                                        className={styles.linkButton}
                                        type="button"
                                        key={itemKey(entry)}
                                        onClick={() => addItem(entry)}
                                      >
                                        Use {entry.itemName}
                                      </button>
                                    ))}
                                    {sameNameIds.length > 0 && (
                                      <small>
                                        Same name as {sameNameIds.join(", ")}.
                                        Each {dunn ? "code" : "ID"} exports
                                        separately.
                                      </small>
                                    )}
                                    {item.buttonNames.length > 1 && (
                                      <small>
                                        Includes names:{" "}
                                        {item.buttonNames.join(", ")}
                                      </small>
                                    )}
                                  </div>
                                </td>
                                {canSelectItems && (
                                  <td className={styles.lastSold}>
                                    {metadata?.lastSeen
                                      ? displayDate(metadata.lastSeen)
                                      : "—"}
                                  </td>
                                )}
                                {canSelectItems && (
                                  <td>
                                    <button
                                      type="button"
                                      className={styles.removeButton}
                                      aria-label={`Remove ${item.itemName}, item ${displayItemId(item.itemId, dunn)}`}
                                      onClick={() => {
                                        setItems((current) =>
                                          current.filter(
                                            (entry) =>
                                              itemKey(entry) !== itemKey(item),
                                          ),
                                        );
                                        changed();
                                      }}
                                    >
                                      Remove
                                    </button>
                                  </td>
                                )}
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    {canSelectItems && (
                      <div className={styles.clearRow}>
                        <button
                          type="button"
                          className={styles.linkButton}
                          onClick={() => {
                            setItems([]);
                            changed();
                          }}
                        >
                          Clear all items
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            </section>
            <section
              className={`${styles.card} ${styles.summaryCard}`}
              aria-labelledby="export-summary-title"
            >
              <header className={styles.cardHead}>
                <h2 id="export-summary-title">Export summary</h2>
              </header>
              <div className={`${styles.cardPad} ${styles.summaryBody}`}>
                <dl className={styles.summary}>
                  <div>
                    <dt>Dates</dt>
                    <dd>
                      {dayCount ? (
                        <>
                          {displayDate(dates.start)} – {displayDate(dates.end)}
                          <small>{plural(dayCount, "day")}</small>
                        </>
                      ) : (
                        "Choose valid dates"
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>Stores</dt>
                    <dd>{selectedStores.length}</dd>
                  </div>
                  <div>
                    <dt>Items</dt>
                    <dd>{items.length}</dd>
                  </div>
                  <div>
                    <dt>
                      {brand === "rusty_taco"
                        ? "Minimum CSV rows"
                        : "Expected CSV rows"}
                    </dt>
                    <dd>
                      {dayCount && items.length && selectedStores.length
                        ? (
                            dayCount *
                            selectedStores.length *
                            items.length
                          ).toLocaleString()
                        : "—"}
                    </dd>
                  </div>
                  <div>
                    <dt>{bi ? "Latest BI report" : "Latest store data"}</dt>
                    <dd>{displayDate(availableThrough)}</dd>
                  </div>
                  {bi && biAvailability?.updatedAt && (
                    <div>
                      <dt>BI updated at</dt>
                      <dd>{timestamp(biAvailability.updatedAt)}</dd>
                    </div>
                  )}
                </dl>
                <div className={styles.stack} aria-live="polite">
                  {bi && !availableThrough && (
                    <div className={`${styles.box} ${styles.warning}`}>
                      No BI reports have been synced for your stores.
                    </div>
                  )}
                  {bi &&
                    biAvailability?.availableFrom &&
                    dates.start < biAvailability.availableFrom && (
                      <div className={`${styles.box} ${styles.warning}`}>
                        BI reports are available from{" "}
                        {displayDate(biAvailability.availableFrom)}. Earlier
                        dates are marked as missing in the CSV.
                      </div>
                    )}
                  {dayCount &&
                  availableThrough &&
                  dates.end > availableThrough ? (
                    <div className={`${styles.box} ${styles.warning}`}>
                      Dates after {displayDate(availableThrough)} may not be
                      processed yet. Unavailable values are left blank and
                      marked in the CSV.
                    </div>
                  ) : null}
                  {!bi && pendingItems > 0 && (
                    <div className={`${styles.box} ${styles.info}`}>
                      {plural(pendingItems, "item")}{" "}
                      {pendingItems === 1 ? "has" : "have"} no selected sales
                      match yet. These rows are marked{" "}
                      <code>unverified_item</code>.
                    </div>
                  )}
                  {exporting && (
                    <div className={styles.caption} role="status">
                      Preparing your CSV and checking store-day coverage…
                    </div>
                  )}
                  {exportResult && (
                    <div
                      className={`${styles.box} ${styles.success}`}
                      role="status"
                    >
                      <strong>Download started</strong>
                      <span className={styles.filename}>
                        {exportResult.filename}
                      </span>
                      {exportResult.rowCount != null && (
                        <span>{plural(exportResult.rowCount, "row")}</span>
                      )}
                    </div>
                  )}
                  {exportResult?.warnings.map((warning) => (
                    <div
                      key={warning}
                      className={`${styles.box} ${styles.warning}`}
                    >
                      {warning}
                    </div>
                  ))}
                </div>
                <footer className={styles.summaryFoot}>
                  <p>
                    {bi
                      ? "One row per date, store, and xFormity code. A synced report shows zero for a code with no sales. Missing store reports leave quantity and sales blank."
                      : brand === "rusty_taco"
                        ? "One row per date, store, item, and sales context. An item sold through multiple combos has separate rows. Coverage is checked during export. Missing or unverified values stay blank; they are never treated as zero."
                        : "One row per date, store, and item. Totals include confirmed amounts. The review columns count receipts with an uncertain quantity or net sales amount. Rows with missing store data or an unverified item stay blank."}
                  </p>
                  {brand === "rusty_taco" && (
                    <>
                      <p>
                        Unknown means the receipt does not reliably identify the
                        parent. Valid quantities and sales are still included.
                        Combo revenue stays on the parent item.
                      </p>
                      <p>
                        Rusty Taco item coverage varies by store and date. Days
                        with only Toast totals have no item detail and remain
                        blank in the CSV.
                      </p>
                    </>
                  )}
                  <div className={styles.columns}>
                    {(brand === "rusty_taco"
                      ? RUSTY_CSV_COLUMNS
                      : [...DUNN_CSV_COLUMNS, "code_system"]
                    ).map((column) => (
                      <span key={column}>{column}</span>
                    ))}
                  </div>
                </footer>
              </div>
            </section>
          </div>
        </fieldset>
        {hasAdminTools && (
          <section
            className={`${styles.card} ${styles.auditCard}`}
            aria-label="Group change history"
          >
            <button
              type="button"
              className={styles.auditToggle}
              aria-expanded={auditOpen}
              aria-controls="group-change-history"
              onClick={() => setAuditOpen((value) => !value)}
            >
              <span>
                <Icon name="history-line" />
                <strong>Group change history</strong>
                <small>Who changed a group and what changed</small>
              </span>
              <Icon
                name={auditOpen ? "arrow-up-s-line" : "arrow-down-s-line"}
              />
            </button>
            {auditOpen && (
              <div id="group-change-history" className={styles.auditBody}>
                <div className={styles.auditToolbar}>
                  <label>
                    <span className={styles.srOnly}>
                      Filter group change history
                    </span>
                    <select
                      className={styles.input}
                      value={auditGroupId ?? ""}
                      onChange={(event) =>
                        setAuditGroupId(
                          event.target.value
                            ? Number(event.target.value)
                            : undefined,
                        )
                      }
                    >
                      <option value="">All groups, including archived</option>
                      {groups.map((entry) => (
                        <option value={entry.id} key={entry.id}>
                          {entry.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    className={styles.button}
                    disabled={auditLoading}
                    onClick={() => void loadAudit()}
                  >
                    <Icon name="refresh-line" />
                    Refresh
                  </button>
                </div>
                {auditError && (
                  <div
                    className={`${styles.alert} ${styles.danger}`}
                    role="alert"
                  >
                    {auditError}
                  </div>
                )}
                {auditEntries.length > 0 && (
                  <div className={styles.tableWrap}>
                    <table className={styles.auditTable}>
                      <thead>
                        <tr>
                          <th>When</th>
                          <th>Group</th>
                          <th>Changed by</th>
                          <th>Changes</th>
                        </tr>
                      </thead>
                      <tbody>
                        {auditEntries.map((entry) => (
                          <tr key={entry.id}>
                            <td>
                              <time dateTime={entry.createdAt}>
                                {timestamp(entry.createdAt)}
                              </time>
                              <small>Version {entry.version}</small>
                            </td>
                            <td>
                              {entry.after?.name ??
                                entry.groupName ??
                                `Group ${entry.groupId}`}
                              {entry.action === "archived" && (
                                <small>Archived</small>
                              )}
                            </td>
                            <td>{entry.actorEmail}</td>
                            <td>
                              {entry.changes.map((change, index) => (
                                <div key={index} className={styles.auditChange}>
                                  {dunn
                                    ? change.replace(/#xf:(\d+)\b/g, "#$1")
                                    : change}
                                </div>
                              ))}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {auditLoading && (
                  <p className={styles.caption} role="status">
                    Loading history…
                  </p>
                )}
                {!auditLoading && !auditError && !auditEntries.length && (
                  <p className={styles.caption}>No saved group changes yet.</p>
                )}
                {auditCursor != null && (
                  <button
                    type="button"
                    className={styles.button}
                    disabled={auditLoading}
                    onClick={() => void loadAudit(auditCursor)}
                  >
                    Show older changes
                  </button>
                )}
              </div>
            )}
          </section>
        )}
      </main>
      <Modal
        show={canManageGroups && Boolean(modal)}
        onHide={() => {
          if (!saving) setModal(null);
        }}
        centered
        className={styles.modalScope}
        backdrop={saving ? "static" : true}
        keyboard={!saving}
        aria-labelledby="item-group-modal-title"
      >
        <Modal.Header closeButton={!saving}>
          <Modal.Title id="item-group-modal-title">
            {modal?.mode === "archive"
              ? "Archive group"
              : modal?.mode === "edit"
                ? "Edit item group"
                : modal?.mode === "copy"
                  ? "Save as copy"
                  : "New item group"}
          </Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {modalError && (
            <div className={`${styles.alert} ${styles.danger}`} role="alert">
              {modalError}
            </div>
          )}
          {modal?.mode === "archive" ? (
            <div className={styles.stack}>
              <p>
                Archive “{group?.name}”? It will no longer appear in the saved
                group list for anyone.
              </p>
              <p className={styles.caption}>
                Its change history will remain available. Your selected items
                and downloaded files are kept.
              </p>
            </div>
          ) : (
            <div className={styles.stack}>
              <label className={styles.field}>
                <span className={styles.label}>Group name</span>
                <input
                  autoFocus
                  className={styles.input}
                  maxLength={80}
                  disabled={saving}
                  placeholder="For example: Bakery pilot items"
                  value={modal?.name ?? ""}
                  onChange={(event) => {
                    setModal((current) =>
                      current ? { ...current, name: event.target.value } : null,
                    );
                    setModalError(null);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && modal && !saving) {
                      event.preventDefault();
                      void persist(modal);
                    }
                  }}
                />
              </label>
              <span className={styles.caption}>
                Saves {plural(items.length, "selected item")}.
              </span>
              <label className={styles.checkbox}>
                <input
                  type="checkbox"
                  disabled={saving}
                  checked={modal?.saveStores ?? false}
                  onChange={(event) =>
                    setModal((current) =>
                      current
                        ? { ...current, saveStores: event.target.checked }
                        : null,
                    )
                  }
                />
                <span>
                  Also save the{" "}
                  {plural(selectedStores.length, "selected store")} as default
                  stores
                </span>
              </label>
              {modal?.mode === "edit" &&
                modal.saveStores &&
                hiddenDefaults.length > 0 && (
                  <span className={styles.caption}>
                    {plural(hiddenDefaults.length, "saved store")} outside your
                    access will be preserved.
                  </span>
                )}
              <p className={styles.caption}>
                This group is shared with people who have {brandConfig.label}{" "}
                Item Sales access. Every saved change is recorded with the
                person who made it.
              </p>
            </div>
          )}
        </Modal.Body>
        <Modal.Footer>
          <button
            type="button"
            className={`${styles.button} ${styles.tallButton}`}
            disabled={saving}
            onClick={() => setModal(null)}
          >
            Cancel
          </button>
          <button
            type="button"
            className={`${styles.button} ${styles.tallButton} ${modal?.mode === "archive" ? styles.dangerButton : styles.solidButton}`}
            disabled={saving}
            onClick={() => {
              if (modal) void persist(modal);
            }}
          >
            {saving
              ? "Saving…"
              : modal?.mode === "archive"
                ? "Archive group"
                : modal?.mode === "edit"
                  ? "Save changes"
                  : "Save group"}
          </button>
        </Modal.Footer>
      </Modal>
      <Modal
        show={switchTo != null}
        onHide={() => setSwitchTo(null)}
        centered
        className={styles.modalScope}
        aria-labelledby="discard-group-title"
      >
        <Modal.Header closeButton>
          <Modal.Title id="discard-group-title">
            Discard unsaved changes?
          </Modal.Title>
        </Modal.Header>
        <Modal.Body>
          Your item list has changes that aren’t saved. Switching groups will
          replace them.
        </Modal.Body>
        <Modal.Footer>
          <button
            type="button"
            autoFocus
            className={`${styles.button} ${styles.tallButton}`}
            onClick={() => setSwitchTo(null)}
          >
            Keep editing
          </button>
          <button
            type="button"
            className={`${styles.button} ${styles.tallButton} ${styles.solidButton}`}
            onClick={() =>
              applyGroup(groups.find((entry) => entry.id === switchTo) ?? null)
            }
          >
            Discard and switch
          </button>
        </Modal.Footer>
      </Modal>
    </>
  );
}
