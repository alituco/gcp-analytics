import { useCallback, useEffect, useMemo, useState } from "react";

import { fetchStores, type Store } from "@/src/lib/api/stores";

import {
  getAiCopilotScopedStores,
  getAiCopilotSession,
  listAiCopilotSessions,
  queryAiCopilot,
  updateAiCopilotSession,
} from "../api/aiCopilotApi";
import type {
  AiCopilotFilterMode,
  AiCopilotFiscalPeriod,
  AiCopilotFilters,
  AiCopilotQueryResponse,
  AiCopilotSessionDetail,
  AiCopilotSessionSummary,
  AiCopilotSessionTurn,
} from "../api/types";

export type AiCopilotStoreOption = {
  storeId: number;
  storeKey: string;
  displayName: string;
  comp: boolean;
};

function normalizeStoreIdNum(storeKey: unknown): number | null {
  const raw = String(storeKey ?? "").trim();
  if (!/^\d+$/.test(raw)) return null;
  const normalized = raw.replace(/^0+/, "") || "0";
  const parsed = Number.parseInt(normalized, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

function defaultAsOf(): string {
  return new Date().toISOString().slice(0, 10);
}

function defaultStart(): string {
  const now = new Date();
  now.setDate(now.getDate() - 6);
  return now.toISOString().slice(0, 10);
}

function toTurnFromQueryResponse(
  resp: AiCopilotQueryResponse,
): AiCopilotSessionTurn {
  return {
    id: Date.now(),
    turnNo: 0,
    question: "",
    answer: resp.answer,
    insights: resp.insights,
    followUps: Array.isArray(resp.followUps) ? resp.followUps : [],
    chart: resp.chart,
    table: resp.table,
    sql: resp.sql,
    createdAt: new Date().toISOString(),
  };
}

export function useAiCopilot() {
  const [stores, setStores] = useState<AiCopilotStoreOption[]>([]);
  const [selectedStoreIds, setSelectedStoreIds] = useState<number[]>([]);
  const [mode, setMode] = useState<AiCopilotFilterMode>("fiscal");
  const [fiscalPeriod, setFiscalPeriod] =
    useState<AiCopilotFiscalPeriod>("PTD");
  const [asOf, setAsOf] = useState<string>(defaultAsOf());
  const [startDate, setStartDate] = useState<string>(defaultStart());
  const [endDate, setEndDate] = useState<string>(defaultAsOf());

  const [sessions, setSessions] = useState<AiCopilotSessionSummary[]>([]);
  const [activeSession, setActiveSession] =
    useState<AiCopilotSessionDetail | null>(null);
  const [activeSessionId, setActiveSessionId] = useState<number | null>(null);
  const [draftQuestion, setDraftQuestion] = useState("");
  const [isBootstrapping, setIsBootstrapping] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadStores = useCallback(async () => {
    const raw = await fetchStores("rusty_taco");
    const parsedAll = raw
      .map((row: Store) => {
        const storeKey = String(row.store_key ?? "");
        return {
          storeId: normalizeStoreIdNum(storeKey),
          storeKey,
          displayName: String(row.display_name),
          comp: row.comp !== false,
        };
      })
      .filter(
        (
          row,
        ): row is {
          storeId: number;
          storeKey: string;
          displayName: string;
          comp: boolean;
        } => Number.isFinite(row.storeId) && (row.storeId ?? 0) > 0,
      )
      .map((row) => ({
        storeId: row.storeId,
        storeKey: row.storeKey,
        displayName: row.displayName,
        comp: row.comp,
      }))
      .sort((a, b) => a.displayName.localeCompare(b.displayName));

    const scoped = await getAiCopilotScopedStores();
    const allowed = new Set(
      Array.isArray(scoped.storeIds)
        ? scoped.storeIds
            .map((id) => Number(id))
            .filter((id) => Number.isFinite(id) && id > 0)
        : [],
    );

    const parsed = parsedAll.filter((row) => allowed.has(row.storeId));
    setStores(parsed);
    setSelectedStoreIds(parsed.map((row) => row.storeId));
  }, []);

  const refreshSessions = useCallback(async () => {
    const list = await listAiCopilotSessions(40);
    setSessions(list);
    return list;
  }, []);

  const loadSession = useCallback(async (sessionId: number) => {
    const detail = await getAiCopilotSession(sessionId);
    setActiveSession(detail);
    setActiveSessionId(detail.id);
    return detail;
  }, []);

  useEffect(() => {
    (async () => {
      try {
        setIsBootstrapping(true);
        setError(null);
        await loadStores();
        await refreshSessions();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load copilot");
      } finally {
        setIsBootstrapping(false);
      }
    })();
  }, [loadStores, refreshSessions]);

  const filters = useMemo<AiCopilotFilters>(() => {
    if (mode === "fiscal") {
      return {
        storeIds: selectedStoreIds,
        mode: "fiscal",
        fiscalPeriod,
        asOf,
      };
    }
    return {
      storeIds: selectedStoreIds,
      mode: "custom",
      startDate,
      endDate,
    };
  }, [asOf, endDate, fiscalPeriod, mode, selectedStoreIds, startDate]);

  const submitQuestion = useCallback(
    async (question: string) => {
      const trimmed = question.trim();
      if (!trimmed) return;
      if (selectedStoreIds.length < 1) {
        setError("Select at least one store");
        return;
      }

      try {
        setIsSubmitting(true);
        setError(null);
        const response = await queryAiCopilot({
          question: trimmed,
          filters,
          sessionId: activeSessionId ?? undefined,
          forceAgentic: true,
        });

        const resolvedSessionId = response.sessionId;
        let detail: AiCopilotSessionDetail;
        if (!activeSession || activeSession.id !== resolvedSessionId) {
          detail = await loadSession(resolvedSessionId);
        } else {
          const synthesizedTurn: AiCopilotSessionTurn = {
            ...toTurnFromQueryResponse(response),
            id: Date.now(),
            turnNo: activeSession.turns.length + 1,
            question: trimmed,
          };
          detail = {
            ...activeSession,
            turns: [...activeSession.turns, synthesizedTurn],
          };
          setActiveSession(detail);
          setActiveSessionId(detail.id);
        }

        setDraftQuestion("");
        await refreshSessions();
        return detail;
      } catch (err) {
        setError(err instanceof Error ? err.message : "Copilot query failed");
        return null;
      } finally {
        setIsSubmitting(false);
      }
    },
    [
      activeSession,
      activeSessionId,
      filters,
      loadSession,
      refreshSessions,
      selectedStoreIds.length,
    ],
  );

  const newChat = useCallback(() => {
    setActiveSession(null);
    setActiveSessionId(null);
    setDraftQuestion("");
    setError(null);
  }, []);

  const saveSessionMeta = useCallback(
    async (
      sessionId: number,
      input: { title?: string; isShared?: boolean },
    ) => {
      const saved = await updateAiCopilotSession(sessionId, input);
      setSessions((prev) =>
        prev.map((session) =>
          session.id === saved.id
            ? {
                ...session,
                title: saved.title,
                isShared: saved.isShared,
                isOwner: saved.isOwner,
                updatedAt: saved.updatedAt,
              }
            : session,
        ),
      );
      if (activeSession && activeSession.id === sessionId) {
        setActiveSession({
          ...activeSession,
          title: input.title ?? activeSession.title,
          isShared:
            input.isShared === undefined
              ? activeSession.isShared
              : input.isShared,
        });
      }
      return saved;
    },
    [activeSession],
  );

  return {
    stores,
    sessions,
    activeSession,
    activeSessionId,
    draftQuestion,
    setDraftQuestion,
    mode,
    setMode,
    fiscalPeriod,
    setFiscalPeriod,
    asOf,
    setAsOf,
    startDate,
    setStartDate,
    endDate,
    setEndDate,
    selectedStoreIds,
    setSelectedStoreIds,
    filters,
    isBootstrapping,
    isSubmitting,
    error,
    setError,
    submitQuestion,
    loadSession,
    refreshSessions,
    newChat,
    saveSessionMeta,
  };
}
