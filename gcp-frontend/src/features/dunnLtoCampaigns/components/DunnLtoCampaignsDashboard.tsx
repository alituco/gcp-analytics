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

import {
  archiveDunnLtoCampaign,
  createDunnLtoCampaign,
  discoverDunnLtoMatches,
  DunnLtoCampaignApiError,
  getDunnLtoCampaign,
  getDunnLtoReadiness,
  listDunnLtoCampaigns,
  preflightDunnLtoCampaign,
  publishDunnLtoCampaign,
  saveDunnLtoCampaignDraft,
} from "../api/dunnLtoCampaignsApi";
import type {
  CreateDunnLtoCampaignBody,
  DunnLtoCampaignDetail,
  DunnLtoCampaignItem,
  DunnLtoCampaignMatch,
  DunnLtoCampaignStatus,
  DunnLtoCampaignSummary,
  DunnLtoDiscoveryMatch,
  DunnLtoMatchDecision,
  DunnLtoPreflightResult,
  SaveDunnLtoDraftBody,
} from "../api/types";

const CAMPAIGN_KEY_RE = /^[a-z0-9]+(?:_[a-z0-9]+)*$/;
const MAX_CAMPAIGN_ITEMS = 250;
const MAX_ALIASES_PER_ITEM = 20;
const MAX_CAMPAIGN_ALIASES = 500;
const MAX_DISCOVERY_DAYS = 366;
const MIN_REASON_LENGTH = 10;
const MAX_REASON_LENGTH = 500;

type CreateForm = CreateDunnLtoCampaignBody & {
  effectiveEndDateText: string;
  cloneFromKey: string;
};

function emptyCreateForm(): CreateForm {
  return {
    key: "",
    label: "",
    description: "",
    effectiveStartDate: "",
    effectiveEndDate: null,
    effectiveEndDateText: "",
    cloneFromKey: "",
  };
}

function cloneCampaign(detail: DunnLtoCampaignDetail): DunnLtoCampaignDetail {
  return {
    metadata: { ...detail.metadata },
    items: detail.items.map((item) => ({ ...item })),
    matches: detail.matches.map((match) => ({
      ...match,
      sourceItemId: match.sourceItemId || match.itemId,
      evidence: match.evidence
        ? {
            ...match.evidence,
            statusValues: [...match.evidence.statusValues],
          }
        : null,
    })),
  };
}

function editableCampaignValue(detail: DunnLtoCampaignDetail) {
  return {
    metadata: {
      key: detail.metadata.key,
      label: detail.metadata.label,
      description: detail.metadata.description,
      effectiveStartDate: detail.metadata.effectiveStartDate,
      effectiveEndDate: detail.metadata.effectiveEndDate,
    },
    items: detail.items,
    matches: detail.matches,
  };
}

function campaignFingerprint(detail: DunnLtoCampaignDetail): string {
  return JSON.stringify(editableCampaignValue(detail));
}

function draftBody(detail: DunnLtoCampaignDetail): SaveDunnLtoDraftBody {
  return {
    expectedVersion: detail.metadata.version,
    ...editableCampaignValue(detail),
  };
}

function statusVariant(status: DunnLtoCampaignStatus): string {
  if (status === "published") return "success";
  if (status === "draft") return "warning";
  return "secondary";
}

function decisionVariant(decision: DunnLtoMatchDecision): string {
  if (decision === "approved") return "success";
  if (decision === "rejected") return "danger";
  return "warning";
}

function preflightVariant(status: DunnLtoPreflightResult["status"]): string {
  if (status === "passed") return "success";
  if (status === "warning") return "warning";
  return "danger";
}

function formatTimestamp(value: string | null): string {
  if (!value) return "—";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}

function formatDateRange(start: string, end: string | null): string {
  return `${start || "—"} → ${end || "open ended"}`;
}

function errorText(error: unknown, fallback: string): string {
  if (error instanceof DunnLtoCampaignApiError && error.status === 409) {
    return `${fallback}: this campaign changed on the server. Refresh before retrying.`;
  }
  return error instanceof Error ? `${fallback}: ${error.message}` : fallback;
}

function validateDraft(detail: DunnLtoCampaignDetail): string[] {
  const errors: string[] = [];
  const metadata = detail.metadata;
  if (
    metadata.key.length < 3 ||
    metadata.key.length > 64 ||
    !CAMPAIGN_KEY_RE.test(metadata.key)
  ) {
    errors.push(
      "Campaign key must be 3–64 lowercase letters, numbers, and underscores.",
    );
  }
  if (!metadata.label.trim()) errors.push("Campaign label is required.");
  if (metadata.label.trim().length > 200) {
    errors.push("Campaign label must be 200 characters or fewer.");
  }
  if (metadata.description.trim().length > 2_000) {
    errors.push("Campaign description must be 2,000 characters or fewer.");
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(metadata.effectiveStartDate)) {
    errors.push("Effective start date is required.");
  }
  if (
    metadata.effectiveEndDate &&
    metadata.effectiveEndDate < metadata.effectiveStartDate
  ) {
    errors.push("Effective end date cannot be before the start date.");
  }

  if (detail.items.length === 0) {
    errors.push("Add at least one expected workbook item.");
  } else if (detail.items.length > MAX_CAMPAIGN_ITEMS) {
    errors.push(`Campaigns can contain at most ${MAX_CAMPAIGN_ITEMS} items.`);
  }

  const itemIds = new Set<string>();
  for (const [index, item] of detail.items.entries()) {
    const itemId = item.itemId.trim();
    if (!/^\d{1,32}$/.test(itemId)) {
      errors.push(
        `Workbook row ${index + 1} needs an item ID containing 1–32 digits.`,
      );
    } else if (itemIds.has(itemId)) {
      errors.push(`Item ID ${itemId} appears more than once.`);
    } else {
      itemIds.add(itemId);
    }
    if (!item.itemName.trim()) {
      errors.push(`Item ID ${itemId || index + 1} needs a workbook item name.`);
    }
    if (!item.exportItemName.trim()) {
      errors.push(`Item ID ${itemId || index + 1} needs an export item name.`);
    } else if (/^[=+\-@]/.test(item.exportItemName.trim())) {
      errors.push(
        `Item ID ${itemId || index + 1} export name cannot begin with =, +, -, or @.`,
      );
    }
  }

  const pairKeys = new Set<string>();
  for (const [index, match] of detail.matches.entries()) {
    const targetItemId = match.itemId.trim();
    const sourceItemId = match.sourceItemId.trim();
    const buttonName = match.buttonName;
    if (!itemIds.has(targetItemId)) {
      errors.push(
        `Alias ${index + 1} references missing target workbook item ID ${
          targetItemId || "—"
        }.`,
      );
    }
    if (!/^\d{1,32}$/.test(sourceItemId)) {
      errors.push(
        `Alias ${index + 1} needs a source POS item ID containing 1–32 digits.`,
      );
    }
    if (!buttonName.trim()) {
      errors.push(`Alias ${index + 1} needs an exact button name.`);
      continue;
    }
    if (buttonName.length > 500) {
      errors.push(`Alias ${index + 1} must be 500 characters or fewer.`);
    }
    // Whitespace is significant in the POS value. Validate and deduplicate the
    // raw string so the value sent to the backend remains exact.
    const pairKey = `${sourceItemId}\0${buttonName}`;
    if (pairKeys.has(pairKey)) {
      errors.push(`Duplicate exact pair: ${sourceItemId} + ${buttonName}.`);
    }
    pairKeys.add(pairKey);
  }
  if (detail.matches.length > MAX_CAMPAIGN_ALIASES) {
    errors.push(
      `Campaigns can contain at most ${MAX_CAMPAIGN_ALIASES} exact aliases.`,
    );
  }
  for (const item of detail.items) {
    const count = detail.matches.filter(
      (match) => match.itemId === item.itemId,
    ).length;
    if (count > MAX_ALIASES_PER_ITEM) {
      errors.push(
        `Item ID ${item.itemId} can contain at most ${MAX_ALIASES_PER_ITEM} aliases.`,
      );
    }
  }
  return errors;
}

function discoveryDayDistance(startDate: string, endDate: string): number {
  const start = new Date(`${startDate}T00:00:00.000Z`).getTime();
  const end = new Date(`${endDate}T00:00:00.000Z`).getTime();
  return Math.round((end - start) / 86_400_000);
}

function latestCampaignDiscoveryDate(
  detail: DunnLtoCampaignDetail,
  latestCompleteDate: string | null,
): string | null {
  if (!latestCompleteDate) return null;
  const limit =
    detail.metadata.effectiveEndDate &&
    detail.metadata.effectiveEndDate < latestCompleteDate
      ? detail.metadata.effectiveEndDate
      : latestCompleteDate;
  return limit >= detail.metadata.effectiveStartDate ? limit : null;
}

function mergeDiscovery(
  current: DunnLtoCampaignMatch[],
  discovered: DunnLtoDiscoveryMatch[],
): DunnLtoCampaignMatch[] {
  const byPair = new Map(
    current.map((match) => [
      `${match.sourceItemId}\0${match.buttonName}`,
      match,
    ]),
  );
  for (const match of discovered) {
    const key = `${match.itemId}\0${match.buttonName}`;
    const existing = byPair.get(key);
    byPair.set(key, {
      itemId: existing?.itemId ?? match.itemId,
      sourceItemId: match.itemId,
      buttonName: match.buttonName,
      decision: existing?.decision ?? "pending",
      notes: existing?.notes ?? null,
      evidence: match.evidence,
    });
  }
  return [...byPair.values()].sort(
    (left, right) =>
      left.itemId.localeCompare(right.itemId, undefined, { numeric: true }) ||
      left.sourceItemId.localeCompare(right.sourceItemId, undefined, {
        numeric: true,
      }) ||
      left.buttonName.localeCompare(right.buttonName),
  );
}

function evidenceText(match: DunnLtoCampaignMatch): string {
  const evidence = match.evidence;
  if (!evidence) return "No observed evidence";
  return `${evidence.firstBusinessDate ?? "—"} → ${
    evidence.lastBusinessDate ?? "—"
  } · ${evidence.anyRows}/${evidence.closedRows} any/closed rows · ${
    evidence.anyStores
  }/${evidence.closedStores} stores`;
}

function campaignCounts(detail: DunnLtoCampaignDetail) {
  const approvedMatches = detail.matches.filter(
    (match) => match.decision === "approved",
  );
  const approvedIds = new Set(approvedMatches.map((match) => match.itemId));
  return {
    workbookItems: detail.items.length,
    approvedItems: approvedIds.size,
    approvedPairs: approvedMatches.length,
    pendingItems: detail.items.filter((item) => !approvedIds.has(item.itemId))
      .length,
  };
}

export default function DunnLtoCampaignsDashboard() {
  const [campaigns, setCampaigns] = useState<DunnLtoCampaignSummary[]>([]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [detail, setDetail] = useState<DunnLtoCampaignDetail | null>(null);
  const [savedFingerprint, setSavedFingerprint] = useState("");
  const [preflight, setPreflight] = useState<DunnLtoPreflightResult | null>(
    null,
  );
  const [selectedDiscoveryIds, setSelectedDiscoveryIds] = useState<Set<string>>(
    new Set(),
  );
  const [discoveryStartDate, setDiscoveryStartDate] = useState("");
  const [discoveryEndDate, setDiscoveryEndDate] = useState("");
  const [discoveryLatestCompleteDate, setDiscoveryLatestCompleteDate] =
    useState<string | null>(null);
  const [discoveryReadinessLoading, setDiscoveryReadinessLoading] =
    useState(false);
  const [discoveryReadinessError, setDiscoveryReadinessError] = useState<
    string | null
  >(null);

  const [listLoading, setListLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [preflighting, setPreflighting] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState<CreateForm>(emptyCreateForm);
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishReason, setPublishReason] = useState("");
  const [publishConfirmed, setPublishConfirmed] = useState(false);

  const isDraft = detail?.metadata.status === "draft";
  const isDirty = Boolean(
    detail &&
    savedFingerprint &&
    campaignFingerprint(detail) !== savedFingerprint,
  );
  const draftErrors = useMemo(
    () => (detail ? validateDraft(detail) : []),
    [detail],
  );
  const normalizedPublishReason = publishReason.trim();
  const publishReasonValid =
    normalizedPublishReason.length >= MIN_REASON_LENGTH &&
    normalizedPublishReason.length <= MAX_REASON_LENGTH;
  const counts = useMemo(
    () => (detail ? campaignCounts(detail) : null),
    [detail],
  );
  const discoveryMaxDate = detail
    ? latestCampaignDiscoveryDate(detail, discoveryLatestCompleteDate)
    : null;

  const refreshCampaigns = useCallback(async () => {
    setListLoading(true);
    setError(null);
    try {
      const next = await listDunnLtoCampaigns();
      setCampaigns(next);
      setSelectedKey((current) => {
        if (current && next.some((campaign) => campaign.key === current)) {
          return current;
        }
        return next[0]?.key ?? null;
      });
    } catch (loadError) {
      setError(errorText(loadError, "Unable to load Dunn LTO campaigns"));
    } finally {
      setListLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshCampaigns();
  }, [refreshCampaigns]);

  useEffect(() => {
    if (!selectedKey) {
      setDetail(null);
      setSavedFingerprint("");
      setDiscoveryLatestCompleteDate(null);
      setDiscoveryEndDate("");
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    setDiscoveryReadinessLoading(true);
    setDiscoveryReadinessError(null);
    setDiscoveryLatestCompleteDate(null);
    setDiscoveryEndDate("");
    setError(null);
    setPreflight(null);
    void Promise.allSettled([
      getDunnLtoCampaign(selectedKey),
      getDunnLtoReadiness(),
    ])
      .then(([campaignResult, readinessResult]) => {
        if (cancelled) return;
        if (campaignResult.status === "rejected") {
          setError(errorText(campaignResult.reason, "Unable to load campaign"));
          return;
        }
        const next = cloneCampaign(campaignResult.value);
        setDetail(next);
        setSavedFingerprint(campaignFingerprint(next));
        setSelectedDiscoveryIds(
          new Set(next.items.map((item) => item.itemId).filter(Boolean)),
        );
        setDiscoveryStartDate(next.metadata.effectiveStartDate);
        if (readinessResult.status === "fulfilled") {
          const latestCompleteDate = readinessResult.value.latestCompleteDate;
          setDiscoveryLatestCompleteDate(latestCompleteDate);
          setDiscoveryEndDate(
            latestCampaignDiscoveryDate(next, latestCompleteDate) ?? "",
          );
        } else {
          setDiscoveryReadinessError(
            errorText(
              readinessResult.reason,
              "Unable to verify the latest complete Dunn date",
            ),
          );
        }
      })
      .finally(() => {
        if (!cancelled) {
          setDetailLoading(false);
          setDiscoveryReadinessLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectedKey]);

  useEffect(() => {
    if (!isDirty) return;
    const preventUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", preventUnload);
    return () => window.removeEventListener("beforeunload", preventUnload);
  }, [isDirty]);

  const updateDraft = useCallback(
    (update: (campaign: DunnLtoCampaignDetail) => void) => {
      setPreflight(null);
      setMessage(null);
      setDetail((current) => {
        if (!current || current.metadata.status !== "draft") return current;
        const next = cloneCampaign(current);
        update(next);
        return next;
      });
    },
    [],
  );

  const selectCampaign = (key: string) => {
    if (
      key !== selectedKey &&
      isDirty &&
      !window.confirm("Discard unsaved campaign changes?")
    ) {
      return;
    }
    setMessage(null);
    setError(null);
    setSelectedKey(key);
  };

  const openCreate = (cloneFromKey = "") => {
    const source = campaigns.find(
      (campaign) =>
        campaign.key === cloneFromKey && campaign.status === "published",
    );
    setCreateForm({
      ...emptyCreateForm(),
      key: source?.key ?? "",
      label: source?.label ?? "",
      description: source?.description ?? "",
      effectiveStartDate: source?.effectiveStartDate ?? "",
      effectiveEndDateText: source?.effectiveEndDate ?? "",
      cloneFromKey: source?.key ?? "",
    });
    setCreateOpen(true);
    setError(null);
  };

  const selectCloneSource = (cloneFromKey: string) => {
    const source = campaigns.find(
      (campaign) =>
        campaign.key === cloneFromKey && campaign.status === "published",
    );
    setCreateForm((current) =>
      source
        ? {
            ...current,
            key: source.key,
            label: source.label,
            description: source.description,
            effectiveStartDate: source.effectiveStartDate,
            effectiveEndDate: source.effectiveEndDate,
            effectiveEndDateText: source.effectiveEndDate ?? "",
            cloneFromKey: source.key,
          }
        : { ...current, cloneFromKey: "" },
    );
  };

  const createCampaign = async () => {
    const key = createForm.key.trim().toLowerCase();
    const label = createForm.label.trim();
    const description = createForm.description.trim();
    if (key.length < 3 || key.length > 64 || !CAMPAIGN_KEY_RE.test(key)) {
      setError(
        "Campaign key must be 3–64 lowercase letters, numbers, and underscores.",
      );
      return;
    }
    if (!label || !createForm.effectiveStartDate) {
      setError("Campaign label and effective start date are required.");
      return;
    }
    if (label.length > 200 || description.length > 2_000) {
      setError(
        "Campaign labels must be at most 200 characters and descriptions at most 2,000 characters.",
      );
      return;
    }
    if (
      createForm.effectiveEndDateText &&
      createForm.effectiveEndDateText < createForm.effectiveStartDate
    ) {
      setError("Effective end date cannot be before the start date.");
      return;
    }
    setCreating(true);
    setError(null);
    try {
      const created = await createDunnLtoCampaign({
        key,
        label,
        description,
        effectiveStartDate: createForm.effectiveStartDate,
        effectiveEndDate: createForm.effectiveEndDateText || null,
        ...(createForm.cloneFromKey
          ? { cloneFromKey: createForm.cloneFromKey }
          : {}),
      });
      const next = cloneCampaign(created);
      setCreateOpen(false);
      setSelectedKey(next.metadata.key);
      setDetail(next);
      setSavedFingerprint(campaignFingerprint(next));
      setSelectedDiscoveryIds(
        new Set(next.items.map((item) => item.itemId).filter(Boolean)),
      );
      setDiscoveryStartDate(next.metadata.effectiveStartDate);
      setDiscoveryEndDate(
        latestCampaignDiscoveryDate(next, discoveryLatestCompleteDate) ?? "",
      );
      setMessage(`Draft ${next.metadata.label} created.`);
      await refreshCampaigns();
    } catch (createError) {
      setError(errorText(createError, "Unable to create campaign"));
    } finally {
      setCreating(false);
    }
  };

  const saveDraft = async () => {
    if (!detail || !isDraft) return;
    if (draftErrors.length > 0) {
      setError(draftErrors[0]);
      return;
    }
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const saved = await saveDunnLtoCampaignDraft(
        detail.metadata.key,
        draftBody(detail),
      );
      const next = cloneCampaign(saved);
      setDetail(next);
      setSavedFingerprint(campaignFingerprint(next));
      setDiscoveryStartDate(next.metadata.effectiveStartDate);
      setDiscoveryEndDate(
        latestCampaignDiscoveryDate(next, discoveryLatestCompleteDate) ?? "",
      );
      setPreflight(null);
      setMessage(`Draft saved as version ${next.metadata.version}.`);
      await refreshCampaigns();
    } catch (saveError) {
      setError(errorText(saveError, "Unable to save draft"));
    } finally {
      setSaving(false);
    }
  };

  const discover = async () => {
    if (!detail || !isDraft) return;
    if (isDirty) {
      setError("Save the current draft before discovering POS aliases.");
      return;
    }
    if (
      discoveryReadinessLoading ||
      discoveryReadinessError ||
      !discoveryMaxDate
    ) {
      setError(
        "A complete Dunn business date is required before running discovery.",
      );
      return;
    }
    const itemIds = [...selectedDiscoveryIds].filter(Boolean).sort();
    if (itemIds.length === 0) {
      setError("Select at least one item ID to discover.");
      return;
    }
    if (itemIds.length > MAX_CAMPAIGN_ITEMS) {
      setError(`Discovery supports at most ${MAX_CAMPAIGN_ITEMS} item IDs.`);
      return;
    }
    if (
      !discoveryStartDate ||
      !discoveryEndDate ||
      discoveryStartDate > discoveryEndDate
    ) {
      setError("Choose a valid discovery date range.");
      return;
    }
    if (discoveryEndDate > discoveryMaxDate) {
      setError(
        `Discovery cannot go beyond the latest available campaign date, ${discoveryMaxDate}.`,
      );
      return;
    }
    if (
      discoveryDayDistance(discoveryStartDate, discoveryEndDate) >=
      MAX_DISCOVERY_DAYS
    ) {
      setError(
        `Discovery date ranges must be shorter than ${MAX_DISCOVERY_DAYS} days.`,
      );
      return;
    }
    setDiscovering(true);
    setError(null);
    setMessage(null);
    try {
      const discovered = await discoverDunnLtoMatches(detail.metadata.key, {
        itemIds,
        startDate: discoveryStartDate,
        endDate: discoveryEndDate,
      });
      updateDraft((campaign) => {
        campaign.matches = mergeDiscovery(campaign.matches, discovered);
      });
      setMessage(
        discovered.length === 0
          ? "Discovery completed with no observed aliases. Selected items remain pending."
          : `Discovery found ${discovered.length} exact item/button pair${
              discovered.length === 1 ? "" : "s"
            }. Review and approve or reject each alias, then save the draft.`,
      );
    } catch (discoverError) {
      setError(errorText(discoverError, "Unable to discover POS aliases"));
    } finally {
      setDiscovering(false);
    }
  };

  const runPreflight = async () => {
    if (!detail) return;
    if (isDirty) {
      setError("Save the draft before running preflight.");
      return;
    }
    if (draftErrors.length > 0) {
      setError(draftErrors[0]);
      return;
    }
    setPreflighting(true);
    setError(null);
    setMessage(null);
    try {
      const result = await preflightDunnLtoCampaign(detail.metadata.key, {
        expectedVersion: detail.metadata.version,
      });
      setPreflight(result);
      setMessage(
        result.status === "failed"
          ? "Preflight failed. Resolve blocking issues before publishing."
          : `Preflight ${result.status}. Review the evidence below.`,
      );
    } catch (preflightError) {
      setError(errorText(preflightError, "Unable to run preflight"));
    } finally {
      setPreflighting(false);
    }
  };

  const openPublish = () => {
    if (!detail || !isDraft) return;
    if (
      isDirty ||
      !preflight ||
      preflight.version !== detail.metadata.version
    ) {
      setError("Save and preflight the current draft before publishing.");
      return;
    }
    if (preflight.status === "failed") {
      setError("Resolve preflight errors before publishing.");
      return;
    }
    setPublishReason("");
    setPublishConfirmed(false);
    setError(null);
    setPublishOpen(true);
  };

  const publish = async () => {
    if (!detail || !isDraft) return;
    if (!publishReasonValid || !publishConfirmed) return;
    setPublishing(true);
    setError(null);
    try {
      const published = await publishDunnLtoCampaign(detail.metadata.key, {
        expectedVersion: detail.metadata.version,
        reason: normalizedPublishReason,
      });
      const next = cloneCampaign(published);
      setDetail(next);
      setSavedFingerprint(campaignFingerprint(next));
      setPublishOpen(false);
      setPreflight(null);
      setMessage(
        `Published ${next.metadata.label} version ${next.metadata.version}.`,
      );
      await refreshCampaigns();
    } catch (publishError) {
      setError(errorText(publishError, "Unable to publish campaign"));
    } finally {
      setPublishing(false);
    }
  };

  const archive = async () => {
    if (!detail || detail.metadata.status === "archived") return;
    if (isDirty) {
      setError("Save or discard draft changes before archiving.");
      return;
    }
    if (
      !window.confirm(
        `Archive ${detail.metadata.label}? Archived campaigns cannot be selected for new exports.`,
      )
    ) {
      return;
    }
    setArchiving(true);
    setError(null);
    try {
      const archived = await archiveDunnLtoCampaign(detail.metadata.key, {
        expectedVersion: detail.metadata.version,
        reason: "Archived from Dunn LTO Campaign Manager",
      });
      const next = cloneCampaign(archived);
      setDetail(next);
      setSavedFingerprint(campaignFingerprint(next));
      setPreflight(null);
      setMessage(`${next.metadata.label} archived.`);
      await refreshCampaigns();
    } catch (archiveError) {
      setError(errorText(archiveError, "Unable to archive campaign"));
    } finally {
      setArchiving(false);
    }
  };

  const updateItem = (index: number, patch: Partial<DunnLtoCampaignItem>) => {
    const oldItemId = detail?.items[index]?.itemId;
    if (
      oldItemId !== undefined &&
      patch.itemId !== undefined &&
      patch.itemId !== oldItemId
    ) {
      setSelectedDiscoveryIds((current) => {
        const ids = new Set(current);
        ids.delete(oldItemId);
        if (patch.itemId) ids.add(patch.itemId);
        return ids;
      });
    }
    updateDraft((campaign) => {
      const existing = campaign.items[index];
      if (!existing) return;
      const previousItemId = existing.itemId;
      const next = { ...existing, ...patch };
      campaign.items[index] = next;
      if (patch.itemId !== undefined && patch.itemId !== previousItemId) {
        campaign.matches = campaign.matches.map((match) =>
          match.itemId === previousItemId
            ? { ...match, itemId: patch.itemId ?? "" }
            : match,
        );
      }
    });
  };

  const addItem = () => {
    updateDraft((campaign) => {
      campaign.items.push({
        itemId: "",
        externalId: null,
        itemName: "",
        variation: null,
        exportItemName: "",
        categoryId: null,
        categoryName: null,
        newPrice: null,
        notes: null,
      });
    });
  };

  const removeItem = (index: number) => {
    const item = detail?.items[index];
    if (
      !item ||
      !window.confirm(`Remove workbook item ${item.itemId || "row"}?`)
    ) {
      return;
    }
    updateDraft((campaign) => {
      campaign.items.splice(index, 1);
      campaign.matches = campaign.matches.filter(
        (match) => match.itemId !== item.itemId,
      );
    });
  };

  const addAlias = (itemId: string) => {
    updateDraft((campaign) => {
      campaign.matches.push({
        itemId,
        sourceItemId: itemId,
        buttonName: "",
        decision: "pending",
        notes: null,
        evidence: null,
      });
    });
  };

  const updateAlias = (index: number, patch: Partial<DunnLtoCampaignMatch>) => {
    updateDraft((campaign) => {
      const current = campaign.matches[index];
      if (current) campaign.matches[index] = { ...current, ...patch };
    });
  };

  const removeAlias = (index: number) => {
    updateDraft((campaign) => {
      campaign.matches.splice(index, 1);
    });
  };

  return (
    <Fragment>
      <Seo title="Dunn LTO Campaign Manager" />

      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-2 mb-4">
        <div>
          <h1 className="page-title fw-semibold fs-20 mb-1">
            Dunn LTO Campaign Manager
          </h1>
          <div className="text-muted fs-13">
            Manage exact POS item/button pairs through draft, preflight, and
            immutable published revisions.
          </div>
        </div>
        <div className="d-flex gap-2">
          <Button
            variant="outline-secondary"
            size="sm"
            disabled={listLoading}
            onClick={() => void refreshCampaigns()}
          >
            {listLoading ? (
              <Spinner animation="border" size="sm" className="me-2" />
            ) : (
              <i className="ri-refresh-line me-1" />
            )}
            Refresh
          </Button>
          <Button size="sm" onClick={() => openCreate()}>
            <i className="ri-add-line me-1" />
            New campaign
          </Button>
        </div>
      </div>

      {error ? (
        <Alert variant="danger" dismissible onClose={() => setError(null)}>
          {error}
        </Alert>
      ) : null}
      {message ? (
        <Alert variant="info" dismissible onClose={() => setMessage(null)}>
          {message}
        </Alert>
      ) : null}

      <Row className="g-3">
        <Col xl={4}>
          <Card className="custom-card h-100">
            <Card.Header>
              <Card.Title className="mb-0">Campaigns</Card.Title>
            </Card.Header>
            <Card.Body className="p-0">
              {listLoading && campaigns.length === 0 ? (
                <div className="p-4 text-center text-muted">
                  <Spinner animation="border" size="sm" className="me-2" />
                  Loading campaigns…
                </div>
              ) : campaigns.length === 0 ? (
                <div className="p-4 text-center text-muted">
                  No campaigns configured.
                </div>
              ) : (
                <div className="list-group list-group-flush">
                  {campaigns.map((campaign) => (
                    <button
                      type="button"
                      key={campaign.key}
                      className={`list-group-item list-group-item-action text-start p-3 ${
                        campaign.key === selectedKey ? "active" : ""
                      }`}
                      onClick={() => selectCampaign(campaign.key)}
                    >
                      <div className="d-flex justify-content-between align-items-start gap-2">
                        <div>
                          <div className="fw-semibold">{campaign.label}</div>
                          <div
                            className={
                              campaign.key === selectedKey
                                ? "fs-12 opacity-75"
                                : "text-muted fs-12"
                            }
                          >
                            {campaign.key} · v{campaign.version}
                          </div>
                        </div>
                        <Badge bg={statusVariant(campaign.status)}>
                          {campaign.status}
                        </Badge>
                      </div>
                      <div className="fs-12 mt-2">
                        {campaign.approvedPairCount ?? 0} approved pairs ·{" "}
                        {campaign.approvedItemCount ?? 0}/
                        {campaign.workbookItemCount ?? 0} item IDs
                      </div>
                      <div
                        className={
                          campaign.key === selectedKey
                            ? "fs-12 opacity-75 mt-1"
                            : "text-muted fs-12 mt-1"
                        }
                      >
                        {formatDateRange(
                          campaign.effectiveStartDate,
                          campaign.effectiveEndDate,
                        )}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </Card.Body>
          </Card>
        </Col>

        <Col xl={8}>
          {detailLoading ? (
            <Card className="custom-card">
              <Card.Body className="p-5 text-center text-muted">
                <Spinner animation="border" className="me-2" />
                Loading campaign…
              </Card.Body>
            </Card>
          ) : !detail ? (
            <Card className="custom-card">
              <Card.Body className="p-5 text-center text-muted">
                Select or create a campaign.
              </Card.Body>
            </Card>
          ) : (
            <>
              <Card className="custom-card">
                <Card.Header className="d-flex align-items-center justify-content-between flex-wrap gap-2">
                  <div>
                    <Card.Title className="mb-1">
                      {detail.metadata.label || detail.metadata.key}
                    </Card.Title>
                    <div className="text-muted fs-12">
                      {detail.metadata.key} · revision {detail.metadata.version}{" "}
                      · updated {formatTimestamp(detail.metadata.updatedAt)}
                      {detail.metadata.updatedByEmail
                        ? ` by ${detail.metadata.updatedByEmail}`
                        : ""}
                    </div>
                  </div>
                  <div className="d-flex align-items-center flex-wrap gap-2">
                    {isDirty ? (
                      <Badge bg="warning">Unsaved changes</Badge>
                    ) : null}
                    <Badge bg={statusVariant(detail.metadata.status)}>
                      {detail.metadata.status}
                    </Badge>
                    {detail.metadata.status === "published" ? (
                      <Button
                        size="sm"
                        variant="outline-primary"
                        onClick={() => openCreate(detail.metadata.key)}
                      >
                        Clone to draft
                      </Button>
                    ) : null}
                    {detail.metadata.status !== "archived" ? (
                      <Button
                        size="sm"
                        variant="outline-danger"
                        disabled={archiving}
                        onClick={() => void archive()}
                      >
                        {archiving ? (
                          <Spinner animation="border" size="sm" />
                        ) : (
                          "Archive"
                        )}
                      </Button>
                    ) : null}
                  </div>
                </Card.Header>
                <Card.Body>
                  {detail.metadata.status === "published" ? (
                    <Alert variant="success" className="py-2">
                      This published revision is immutable. Clone it to create a
                      new editable draft.
                    </Alert>
                  ) : detail.metadata.status === "archived" ? (
                    <Alert variant="secondary" className="py-2">
                      This campaign is archived and read-only.
                    </Alert>
                  ) : null}

                  <Row className="g-3">
                    <Col md={6}>
                      <Form.Label>Campaign key</Form.Label>
                      <Form.Control value={detail.metadata.key} disabled />
                    </Col>
                    <Col md={6}>
                      <Form.Label>Display label</Form.Label>
                      <Form.Control
                        value={detail.metadata.label}
                        disabled={!isDraft}
                        onChange={(event) =>
                          updateDraft((campaign) => {
                            campaign.metadata.label = event.target.value;
                          })
                        }
                      />
                    </Col>
                    <Col md={6}>
                      <Form.Label>Effective start</Form.Label>
                      <Form.Control
                        type="date"
                        value={detail.metadata.effectiveStartDate}
                        disabled={!isDraft}
                        onChange={(event) =>
                          updateDraft((campaign) => {
                            campaign.metadata.effectiveStartDate =
                              event.target.value;
                          })
                        }
                      />
                    </Col>
                    <Col md={6}>
                      <Form.Label>Effective end</Form.Label>
                      <Form.Control
                        type="date"
                        value={detail.metadata.effectiveEndDate ?? ""}
                        disabled={!isDraft}
                        onChange={(event) =>
                          updateDraft((campaign) => {
                            campaign.metadata.effectiveEndDate =
                              event.target.value || null;
                          })
                        }
                      />
                    </Col>
                    <Col xs={12}>
                      <Form.Label>Description</Form.Label>
                      <Form.Control
                        as="textarea"
                        rows={2}
                        value={detail.metadata.description}
                        disabled={!isDraft}
                        onChange={(event) =>
                          updateDraft((campaign) => {
                            campaign.metadata.description = event.target.value;
                          })
                        }
                      />
                    </Col>
                  </Row>

                  <div className="d-flex flex-wrap gap-2 mt-3">
                    <Badge bg="light" text="dark" className="border">
                      {counts?.workbookItems ?? 0} workbook items
                    </Badge>
                    <Badge bg="light" text="dark" className="border">
                      {counts?.approvedPairs ?? 0} approved exact pairs
                    </Badge>
                    <Badge bg="light" text="dark" className="border">
                      {counts?.approvedItems ?? 0} approved item IDs
                    </Badge>
                    <Badge
                      bg={
                        (counts?.pendingItems ?? 0) > 0 ? "warning" : "success"
                      }
                    >
                      {counts?.pendingItems ?? 0} pending items
                    </Badge>
                  </div>
                </Card.Body>
              </Card>

              <Card className="custom-card mt-3">
                <Card.Header className="d-flex align-items-center justify-content-between flex-wrap gap-2">
                  <div>
                    <Card.Title className="mb-1">
                      Workbook items and aliases
                    </Card.Title>
                    <div className="text-muted fs-12">
                      Approved aliases map each workbook target to an exact POS
                      source-item-ID/button-name pair. Discovery never approves
                      a pair automatically.
                    </div>
                  </div>
                  {isDraft ? (
                    <Button
                      size="sm"
                      variant="outline-primary"
                      onClick={addItem}
                      disabled={detail.items.length >= MAX_CAMPAIGN_ITEMS}
                    >
                      <i className="ri-add-line me-1" />
                      Add item
                    </Button>
                  ) : null}
                </Card.Header>
                <Card.Body className="p-0">
                  {detail.items.length === 0 ? (
                    <div className="p-4 text-center text-muted">
                      No workbook items. Add an item or clone an existing
                      campaign.
                    </div>
                  ) : (
                    <Table responsive hover className="mb-0 align-middle">
                      <thead>
                        <tr>
                          <th style={{ width: 44 }}>Find</th>
                          <th style={{ minWidth: 220 }}>Workbook item</th>
                          <th style={{ minWidth: 220 }}>Export name</th>
                          <th style={{ minWidth: 440 }}>Exact POS aliases</th>
                          <th style={{ width: 110 }}>State</th>
                          <th style={{ width: 60 }} />
                        </tr>
                      </thead>
                      <tbody>
                        {detail.items.map((item, itemIndex) => {
                          const aliases = detail.matches
                            .map((match, matchIndex) => ({ match, matchIndex }))
                            .filter(
                              ({ match }) => match.itemId === item.itemId,
                            );
                          const approved = aliases.filter(
                            ({ match }) => match.decision === "approved",
                          ).length;
                          const state: DunnLtoMatchDecision =
                            approved > 0
                              ? "approved"
                              : aliases.length > 0 &&
                                  aliases.every(
                                    ({ match }) =>
                                      match.decision === "rejected",
                                  )
                                ? "rejected"
                                : "pending";
                          return (
                            <tr key={`${item.itemId || "new"}:${itemIndex}`}>
                              <td className="text-center">
                                <Form.Check
                                  aria-label={`Discover aliases for item ${
                                    item.itemId || itemIndex + 1
                                  }`}
                                  checked={selectedDiscoveryIds.has(
                                    item.itemId,
                                  )}
                                  disabled={!isDraft || !item.itemId}
                                  onChange={(event) =>
                                    setSelectedDiscoveryIds((current) => {
                                      const next = new Set(current);
                                      if (event.target.checked)
                                        next.add(item.itemId);
                                      else next.delete(item.itemId);
                                      return next;
                                    })
                                  }
                                />
                              </td>
                              <td>
                                <div className="d-grid gap-2">
                                  <div className="d-flex gap-2">
                                    <Form.Control
                                      size="sm"
                                      aria-label="Numeric item ID"
                                      placeholder="Item ID"
                                      value={item.itemId}
                                      disabled={!isDraft}
                                      onChange={(event) =>
                                        updateItem(itemIndex, {
                                          itemId: event.target.value.trim(),
                                        })
                                      }
                                    />
                                    <Form.Control
                                      size="sm"
                                      aria-label="External ID"
                                      placeholder="External ID"
                                      value={item.externalId ?? ""}
                                      disabled={!isDraft}
                                      onChange={(event) =>
                                        updateItem(itemIndex, {
                                          externalId:
                                            event.target.value || null,
                                        })
                                      }
                                    />
                                  </div>
                                  <Form.Control
                                    size="sm"
                                    aria-label="Workbook item name"
                                    placeholder="Workbook item name"
                                    value={item.itemName}
                                    disabled={!isDraft}
                                    onChange={(event) =>
                                      updateItem(itemIndex, {
                                        itemName: event.target.value,
                                      })
                                    }
                                  />
                                  <Form.Control
                                    size="sm"
                                    aria-label="Variation"
                                    placeholder="Variation"
                                    value={item.variation ?? ""}
                                    disabled={!isDraft}
                                    onChange={(event) =>
                                      updateItem(itemIndex, {
                                        variation: event.target.value || null,
                                      })
                                    }
                                  />
                                </div>
                              </td>
                              <td>
                                <Form.Control
                                  size="sm"
                                  aria-label="Canonical export item name"
                                  value={item.exportItemName}
                                  disabled={!isDraft}
                                  onChange={(event) =>
                                    updateItem(itemIndex, {
                                      exportItemName: event.target.value,
                                    })
                                  }
                                />
                                <div className="text-muted fs-12 mt-2">
                                  {item.categoryName || "No category"}
                                  {item.newPrice ? ` · $${item.newPrice}` : ""}
                                </div>
                              </td>
                              <td>
                                <div className="d-grid gap-2">
                                  {aliases.length === 0 ? (
                                    <Alert
                                      variant="warning"
                                      className="py-2 mb-0"
                                    >
                                      Pending: no exact POS alias observed.
                                    </Alert>
                                  ) : (
                                    aliases.map(({ match, matchIndex }) => (
                                      <div
                                        className="border rounded p-2"
                                        key={`${match.itemId}:${match.sourceItemId}:${match.buttonName}:${matchIndex}`}
                                      >
                                        <div className="d-flex gap-2 align-items-start">
                                          <Form.Control
                                            size="sm"
                                            aria-label={`Source POS item ID for target ${match.itemId}`}
                                            title="Source POS item ID"
                                            placeholder="Source POS ID"
                                            value={match.sourceItemId}
                                            maxLength={32}
                                            style={{ maxWidth: 125 }}
                                            disabled={!isDraft}
                                            onChange={(event) =>
                                              updateAlias(matchIndex, {
                                                sourceItemId:
                                                  event.target.value.trim(),
                                              })
                                            }
                                          />
                                          <Form.Control
                                            size="sm"
                                            aria-label="Exact POS button name"
                                            value={match.buttonName}
                                            maxLength={500}
                                            disabled={!isDraft}
                                            onChange={(event) =>
                                              updateAlias(matchIndex, {
                                                buttonName: event.target.value,
                                              })
                                            }
                                          />
                                          <Form.Select
                                            size="sm"
                                            aria-label={`Decision for ${match.buttonName}`}
                                            value={match.decision}
                                            disabled={!isDraft}
                                            onChange={(event) =>
                                              updateAlias(matchIndex, {
                                                decision: event.target
                                                  .value as DunnLtoMatchDecision,
                                              })
                                            }
                                            style={{ maxWidth: 120 }}
                                          >
                                            <option value="pending">
                                              Pending
                                            </option>
                                            <option value="approved">
                                              Approve
                                            </option>
                                            <option value="rejected">
                                              Reject
                                            </option>
                                          </Form.Select>
                                          {isDraft ? (
                                            <Button
                                              size="sm"
                                              variant="outline-danger"
                                              aria-label={`Remove alias ${match.buttonName}`}
                                              onClick={() =>
                                                removeAlias(matchIndex)
                                              }
                                            >
                                              <i className="ri-delete-bin-line" />
                                            </Button>
                                          ) : null}
                                        </div>
                                        <div className="text-muted fs-12 mt-1">
                                          {evidenceText(match)}
                                        </div>
                                      </div>
                                    ))
                                  )}
                                  {isDraft ? (
                                    <Button
                                      size="sm"
                                      variant="outline-secondary"
                                      onClick={() => addAlias(item.itemId)}
                                      disabled={
                                        !item.itemId ||
                                        aliases.length >=
                                          MAX_ALIASES_PER_ITEM ||
                                        detail.matches.length >=
                                          MAX_CAMPAIGN_ALIASES
                                      }
                                    >
                                      <i className="ri-add-line me-1" />
                                      Add exact alias
                                    </Button>
                                  ) : null}
                                </div>
                              </td>
                              <td>
                                <Badge bg={decisionVariant(state)}>
                                  {state}
                                </Badge>
                                <div className="text-muted fs-12 mt-1">
                                  {approved}/{aliases.length} approved
                                </div>
                              </td>
                              <td>
                                {isDraft ? (
                                  <Button
                                    size="sm"
                                    variant="outline-danger"
                                    aria-label={`Remove item ${item.itemId}`}
                                    onClick={() => removeItem(itemIndex)}
                                  >
                                    <i className="ri-delete-bin-line" />
                                  </Button>
                                ) : null}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </Table>
                  )}
                </Card.Body>
              </Card>

              {isDraft ? (
                <Card className="custom-card mt-3">
                  <Card.Header>
                    <Card.Title className="mb-0">
                      Discovery and publication
                    </Card.Title>
                  </Card.Header>
                  <Card.Body>
                    <Row className="g-3 align-items-end">
                      <Col md={4}>
                        <Form.Label>Discovery start</Form.Label>
                        <Form.Control
                          type="date"
                          max={discoveryMaxDate ?? undefined}
                          value={discoveryStartDate}
                          onChange={(event) =>
                            setDiscoveryStartDate(event.target.value)
                          }
                          disabled={
                            discovering ||
                            discoveryReadinessLoading ||
                            Boolean(discoveryReadinessError) ||
                            !discoveryMaxDate
                          }
                        />
                      </Col>
                      <Col md={4}>
                        <Form.Label>Discovery end</Form.Label>
                        <Form.Control
                          type="date"
                          min={discoveryStartDate || undefined}
                          max={discoveryMaxDate ?? undefined}
                          value={discoveryEndDate}
                          onChange={(event) =>
                            setDiscoveryEndDate(event.target.value)
                          }
                          disabled={
                            discovering ||
                            discoveryReadinessLoading ||
                            Boolean(discoveryReadinessError) ||
                            !discoveryMaxDate
                          }
                        />
                      </Col>
                      <Col md={4}>
                        <Button
                          variant="outline-primary"
                          className="w-100"
                          disabled={
                            discovering ||
                            discoveryReadinessLoading ||
                            Boolean(discoveryReadinessError) ||
                            !discoveryMaxDate ||
                            selectedDiscoveryIds.size === 0
                          }
                          onClick={() => void discover()}
                        >
                          {discovering ? (
                            <Spinner
                              animation="border"
                              size="sm"
                              className="me-2"
                            />
                          ) : (
                            <i className="ri-search-line me-1" />
                          )}
                          Discover selected IDs
                        </Button>
                      </Col>
                    </Row>

                    {discoveryReadinessLoading ? (
                      <div className="text-muted fs-12 mt-2">
                        <Spinner
                          animation="border"
                          size="sm"
                          className="me-2"
                        />
                        Checking the latest complete Dunn business date…
                      </div>
                    ) : discoveryReadinessError ? (
                      <Alert variant="warning" className="mt-3 mb-0 py-2">
                        {discoveryReadinessError}. Refresh the page before
                        running discovery.
                      </Alert>
                    ) : discoveryMaxDate ? (
                      <div className="text-muted fs-12 mt-2">
                        Discovery is capped at {discoveryMaxDate}, the latest
                        complete date within this campaign window.
                      </div>
                    ) : (
                      <Alert variant="warning" className="mt-3 mb-0 py-2">
                        No complete Dunn business date falls within this
                        campaign window yet.
                      </Alert>
                    )}

                    {draftErrors.length > 0 ? (
                      <Alert variant="warning" className="mt-3 mb-0 py-2">
                        <div className="fw-semibold">Draft needs review</div>
                        <ul className="mb-0 ps-3">
                          {draftErrors.slice(0, 8).map((validationError) => (
                            <li key={validationError}>{validationError}</li>
                          ))}
                        </ul>
                      </Alert>
                    ) : null}

                    <div className="d-flex justify-content-end flex-wrap gap-2 mt-3">
                      <Button
                        variant="outline-secondary"
                        disabled={saving || !isDirty || draftErrors.length > 0}
                        onClick={() => void saveDraft()}
                      >
                        {saving ? (
                          <Spinner
                            animation="border"
                            size="sm"
                            className="me-2"
                          />
                        ) : (
                          <i className="ri-save-line me-1" />
                        )}
                        Save draft
                      </Button>
                      <Button
                        variant="outline-info"
                        disabled={
                          preflighting || isDirty || draftErrors.length > 0
                        }
                        onClick={() => void runPreflight()}
                      >
                        {preflighting ? (
                          <Spinner
                            animation="border"
                            size="sm"
                            className="me-2"
                          />
                        ) : (
                          <i className="ri-shield-check-line me-1" />
                        )}
                        Run preflight
                      </Button>
                      <Button
                        variant="success"
                        disabled={
                          isDirty ||
                          !preflight ||
                          preflight.status === "failed" ||
                          preflight.version !== detail.metadata.version
                        }
                        onClick={openPublish}
                      >
                        <i className="ri-send-plane-line me-1" />
                        Publish revision
                      </Button>
                    </div>
                  </Card.Body>
                </Card>
              ) : detail.metadata.status === "published" ? (
                <div className="d-flex justify-content-end mt-3">
                  <Button
                    variant="outline-info"
                    disabled={preflighting}
                    onClick={() => void runPreflight()}
                  >
                    {preflighting ? (
                      <Spinner animation="border" size="sm" className="me-2" />
                    ) : (
                      <i className="ri-shield-check-line me-1" />
                    )}
                    Re-run published preflight
                  </Button>
                </div>
              ) : null}

              {preflight ? (
                <Card className="custom-card mt-3">
                  <Card.Header className="d-flex align-items-center justify-content-between gap-2">
                    <Card.Title className="mb-0">Preflight evidence</Card.Title>
                    <Badge bg={preflightVariant(preflight.status)}>
                      {preflight.status}
                    </Badge>
                  </Card.Header>
                  <Card.Body>
                    <div className="d-flex flex-wrap gap-2 mb-3">
                      <Badge bg="light" text="dark" className="border">
                        v{preflight.version}
                      </Badge>
                      <Badge bg="light" text="dark" className="border">
                        {preflight.approvedPairCount} pairs
                      </Badge>
                      <Badge bg="light" text="dark" className="border">
                        {preflight.approvedItemCount}/
                        {preflight.workbookItemCount} items
                      </Badge>
                      <Badge bg="light" text="dark" className="border">
                        {preflight.outputRows} output rows
                      </Badge>
                      <Badge bg="light" text="dark" className="border">
                        {preflight.stores} stores
                      </Badge>
                      <Badge bg="light" text="dark" className="border">
                        Latest complete:{" "}
                        {preflight.latestCompleteDate ?? "none"}
                      </Badge>
                    </div>

                    {preflight.issues.length > 0 ? (
                      <div className="d-grid gap-2 mb-3">
                        {preflight.issues.map((issue, index) => (
                          <Alert
                            key={`${issue.code}:${issue.itemId}:${issue.buttonName}:${index}`}
                            variant={
                              issue.severity === "error"
                                ? "danger"
                                : issue.severity === "warning"
                                  ? "warning"
                                  : "info"
                            }
                            className="py-2 mb-0"
                          >
                            <span className="fw-semibold">{issue.code}</span>:{" "}
                            {issue.message}
                          </Alert>
                        ))}
                      </div>
                    ) : (
                      <Alert variant="success" className="py-2">
                        No preflight issues found.
                      </Alert>
                    )}

                    {preflight.pairs.length > 0 ? (
                      <Table responsive size="sm" className="mb-0">
                        <thead>
                          <tr>
                            <th>Item ID</th>
                            <th>Exact button name</th>
                            <th>Dates</th>
                            <th className="text-end">Rows</th>
                            <th className="text-end">Stores</th>
                            <th className="text-end">Quantity</th>
                            <th className="text-end">Net sales</th>
                          </tr>
                        </thead>
                        <tbody>
                          {preflight.pairs.map((pair) => (
                            <tr key={`${pair.itemId}:${pair.buttonName}`}>
                              <td>{pair.itemId}</td>
                              <td>{pair.buttonName}</td>
                              <td>
                                {pair.firstBusinessDate ?? "—"} →{" "}
                                {pair.lastBusinessDate ?? "—"}
                              </td>
                              <td className="text-end">{pair.rows}</td>
                              <td className="text-end">{pair.stores}</td>
                              <td className="text-end">{pair.quantity}</td>
                              <td className="text-end">{pair.netSales}</td>
                            </tr>
                          ))}
                        </tbody>
                      </Table>
                    ) : null}
                    <div className="text-muted fs-12 mt-3">
                      Config {preflight.configHash} · generated{" "}
                      {formatTimestamp(preflight.generatedAt)}
                    </div>
                  </Card.Body>
                </Card>
              ) : null}
            </>
          )}
        </Col>
      </Row>

      <Modal
        show={createOpen}
        onHide={() => {
          if (!creating) {
            setCreateOpen(false);
            setError(null);
          }
        }}
        centered
        backdrop={creating ? "static" : true}
      >
        <Modal.Header closeButton={!creating}>
          <Modal.Title>
            {createForm.cloneFromKey
              ? "Create Dunn LTO draft revision"
              : "Create Dunn LTO campaign"}
          </Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {error ? <Alert variant="danger">{error}</Alert> : null}
          <Row className="g-3">
            <Col xs={12}>
              <Form.Label>Clone from</Form.Label>
              <Form.Select
                value={createForm.cloneFromKey}
                disabled={creating}
                onChange={(event) => selectCloneSource(event.target.value)}
              >
                <option value="">Blank campaign</option>
                {campaigns
                  .filter((campaign) => campaign.status === "published")
                  .map((campaign) => (
                    <option key={campaign.key} value={campaign.key}>
                      {campaign.label} ({campaign.key})
                    </option>
                  ))}
              </Form.Select>
              <Form.Text className="text-muted">
                A clone defaults to the same key, creating the next revision.
                Change the key below only to branch into a separate campaign.
              </Form.Text>
            </Col>
            <Col md={6}>
              <Form.Label>Campaign key</Form.Label>
              <Form.Control
                placeholder="winter_2026"
                value={createForm.key}
                maxLength={64}
                disabled={creating}
                onChange={(event) =>
                  setCreateForm((current) => ({
                    ...current,
                    key: event.target.value.toLowerCase(),
                  }))
                }
              />
            </Col>
            <Col md={6}>
              <Form.Label>Display label</Form.Label>
              <Form.Control
                placeholder="Winter 2026"
                value={createForm.label}
                maxLength={200}
                disabled={creating}
                onChange={(event) =>
                  setCreateForm((current) => ({
                    ...current,
                    label: event.target.value,
                  }))
                }
              />
            </Col>
            <Col md={6}>
              <Form.Label>Effective start</Form.Label>
              <Form.Control
                type="date"
                value={createForm.effectiveStartDate}
                disabled={creating}
                onChange={(event) =>
                  setCreateForm((current) => ({
                    ...current,
                    effectiveStartDate: event.target.value,
                  }))
                }
              />
            </Col>
            <Col md={6}>
              <Form.Label>Effective end</Form.Label>
              <Form.Control
                type="date"
                min={createForm.effectiveStartDate || undefined}
                value={createForm.effectiveEndDateText}
                disabled={creating}
                onChange={(event) =>
                  setCreateForm((current) => ({
                    ...current,
                    effectiveEndDateText: event.target.value,
                  }))
                }
              />
            </Col>
            <Col xs={12}>
              <Form.Label>Description</Form.Label>
              <Form.Control
                as="textarea"
                rows={3}
                value={createForm.description}
                maxLength={2_000}
                disabled={creating}
                onChange={(event) =>
                  setCreateForm((current) => ({
                    ...current,
                    description: event.target.value,
                  }))
                }
              />
            </Col>
          </Row>
        </Modal.Body>
        <Modal.Footer>
          <Button
            variant="outline-secondary"
            disabled={creating}
            onClick={() => {
              setCreateOpen(false);
              setError(null);
            }}
          >
            Cancel
          </Button>
          <Button disabled={creating} onClick={() => void createCampaign()}>
            {creating ? (
              <Spinner animation="border" size="sm" className="me-2" />
            ) : (
              <i className="ri-add-line me-1" />
            )}
            {createForm.cloneFromKey
              ? "Create draft revision"
              : "Create campaign draft"}
          </Button>
        </Modal.Footer>
      </Modal>

      <Modal
        show={publishOpen}
        onHide={() => {
          if (!publishing) {
            setPublishOpen(false);
            setError(null);
          }
        }}
        centered
        backdrop={publishing ? "static" : true}
      >
        <Modal.Header closeButton={!publishing}>
          <Modal.Title>Publish campaign revision</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {error ? <Alert variant="danger">{error}</Alert> : null}
          <Alert variant={preflight?.status === "warning" ? "warning" : "info"}>
            Publishing freezes revision {detail?.metadata.version}. Future edits
            must be made in a new draft revision.
          </Alert>
          <Form.Label>Publication reason</Form.Label>
          <Form.Control
            as="textarea"
            rows={3}
            placeholder="Describe the evidence and approval for this revision."
            value={publishReason}
            maxLength={MAX_REASON_LENGTH}
            disabled={publishing}
            onChange={(event) => setPublishReason(event.target.value)}
          />
          <Form.Text
            className={
              publishReason.length > 0 && !publishReasonValid
                ? "text-danger"
                : "text-muted"
            }
          >
            Enter {MIN_REASON_LENGTH}–{MAX_REASON_LENGTH} characters after
            trimming whitespace.
          </Form.Text>
          <Form.Check
            className="mt-3"
            id="confirm-dunn-lto-publish"
            checked={publishConfirmed}
            disabled={publishing}
            onChange={(event) => setPublishConfirmed(event.target.checked)}
            label="I reviewed the preflight evidence and approve these exact export pairs."
          />
        </Modal.Body>
        <Modal.Footer>
          <Button
            variant="outline-secondary"
            disabled={publishing}
            onClick={() => {
              setPublishOpen(false);
              setError(null);
            }}
          >
            Cancel
          </Button>
          <Button
            variant="success"
            disabled={publishing || !publishReasonValid || !publishConfirmed}
            onClick={() => void publish()}
          >
            {publishing ? (
              <Spinner animation="border" size="sm" className="me-2" />
            ) : (
              <i className="ri-send-plane-line me-1" />
            )}
            Publish revision
          </Button>
        </Modal.Footer>
      </Modal>
    </Fragment>
  );
}
