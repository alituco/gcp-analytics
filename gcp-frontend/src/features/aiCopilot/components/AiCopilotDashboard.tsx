import dynamic from "next/dynamic";
import React, {
  Fragment,
  KeyboardEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Alert,
  Badge,
  Button,
  Dropdown,
  Form,
  Spinner,
  Table,
} from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";

import { useAiCopilot } from "../hooks/useAiCopilot";
import type { AiCopilotSessionTurn } from "../api/types";

const SpkApexcharts = dynamic(
  () =>
    import("@/shared/@spk-reusable-components/reusable-plugins/spk-apexcharts"),
  { ssr: false },
);

const STARTER_PROMPTS = [
  "Why were invoices more expensive this period compared to last period?",
  "Which categories drove the largest invoice cost increase?",
  "Since labor % net sales was high, what hours wasted the most labor?",
  "Show top labor waste hours by store for this period.",
  "Which stores had the highest labor % of net sales this week?",
];

function formatCell(value: unknown): string {
  if (value === null || value === undefined) return "-";
  if (typeof value === "number") {
    return Number.isFinite(value) ? value.toLocaleString() : "-";
  }
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return String(value);
}

function toNum(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const parsed = Number(
    String(value ?? "")
      .replace(/,/g, "")
      .trim(),
  );
  return Number.isFinite(parsed) ? parsed : null;
}

function chartConfigForTurn(turn: AiCopilotSessionTurn) {
  if (!turn.chart) return null;
  const xKey = turn.chart.xKey;
  const rows = Array.isArray(turn.table.rows) ? turn.table.rows : [];
  if (rows.length < 1) return null;

  const categories = rows.map((row) => String(row[xKey] ?? ""));
  const series = turn.chart.yKeys.map((key) => ({
    name: key,
    data: rows.map((row) => toNum(row[key]) ?? 0),
  }));

  return {
    options: {
      chart: {
        type: turn.chart.type,
        toolbar: { show: false },
        background: "transparent",
      },
      xaxis: {
        categories,
        labels: {
          style: { colors: "#7c8ca0", fontSize: "11px" },
          rotate: categories.length > 10 ? -45 : 0,
        },
      },
      yaxis: {
        labels: {
          style: { colors: "#7c8ca0" },
        },
      },
      dataLabels: { enabled: false },
      grid: {
        borderColor: "rgba(255, 255, 255, 0.08)",
        strokeDashArray: 4,
      },
      tooltip: { theme: "dark" },
      legend: {
        labels: { colors: "#9fb0c2" },
      },
    },
    series,
  };
}

function formatScopeSummary(
  mode: "fiscal" | "custom",
  fiscalPeriod: "PTD" | "QTD" | "YTD",
  asOf: string,
  startDate: string,
  endDate: string,
  storesCount: number,
): string {
  if (mode === "fiscal") {
    return `${storesCount} stores • ${fiscalPeriod} as of ${asOf}`;
  }
  return `${storesCount} stores • ${startDate} to ${endDate}`;
}

export default function AiCopilotDashboard() {
  const {
    stores,
    sessions,
    activeSession,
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
    isBootstrapping,
    isSubmitting,
    error,
    setError,
    submitQuestion,
    loadSession,
    newChat,
    saveSessionMeta,
  } = useAiCopilot();

  const [expandedSqlTurnId, setExpandedSqlTurnId] = useState<number | null>(
    null,
  );
  const newestTurnRef = useRef<HTMLElement | null>(null);
  const pendingAutoFocusRef = useRef(false);

  const lastTurn =
    activeSession?.turns?.[activeSession.turns.length - 1] ?? null;
  const recommendedFollowUps = useMemo(() => {
    if (lastTurn && lastTurn.followUps.length > 0) return lastTurn.followUps;
    return STARTER_PROMPTS.slice(0, 3);
  }, [lastTurn]);

  const scopeSummary = useMemo(
    () =>
      formatScopeSummary(
        mode,
        fiscalPeriod,
        asOf,
        startDate,
        endDate,
        selectedStoreIds.length,
      ),
    [asOf, endDate, fiscalPeriod, mode, selectedStoreIds.length, startDate],
  );

  const toggleStore = (storeId: number, checked: boolean) => {
    setSelectedStoreIds((prev) => {
      if (checked) {
        const next = new Set([...prev, storeId]);
        return [...next].sort((a, b) => a - b);
      }
      return prev.filter((id) => id !== storeId);
    });
  };

  const setAllStores = () => {
    setSelectedStoreIds(stores.map((s) => s.storeId));
  };

  const setCompStores = () => {
    setSelectedStoreIds(
      stores.filter((store) => store.comp).map((store) => store.storeId),
    );
  };

  const clearStores = () => {
    setSelectedStoreIds([]);
  };

  const onAsk = async () => {
    pendingAutoFocusRef.current = true;
    await submitQuestion(draftQuestion);
  };

  const onComposerKeyDown = async (
    event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
  ) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      await onAsk();
    }
  };

  useEffect(() => {
    if (!pendingAutoFocusRef.current) return;
    if (isSubmitting) return;
    if (!activeSession?.turns?.length) return;

    const frame = window.requestAnimationFrame(() => {
      newestTurnRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    });
    pendingAutoFocusRef.current = false;
    return () => window.cancelAnimationFrame(frame);
  }, [activeSession?.turns?.length, isSubmitting]);

  const onRenameSession = async () => {
    if (!activeSession) return;
    const nextTitle = window.prompt("Rename session", activeSession.title);
    if (nextTitle === null) return;
    const trimmed = nextTitle.trim();
    if (!trimmed) return;
    try {
      setError(null);
      await saveSessionMeta(activeSession.id, { title: trimmed });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to rename session");
    }
  };

  const onToggleShared = async () => {
    if (!activeSession) return;
    try {
      setError(null);
      await saveSessionMeta(activeSession.id, {
        isShared: !activeSession.isShared,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update sharing");
    }
  };

  return (
    <Fragment>
      <Seo title="AI Copilot" />

      <section className="ai-copilot-v2">
        <div className="ai-copilot-v2__shell">
          {error ? (
            <Alert
              variant="danger"
              dismissible
              onClose={() => setError(null)}
              className="ai-copilot-v2__alert"
            >
              {error}
            </Alert>
          ) : null}

          <header className="ai-copilot-v2__header">
            <div className="ai-copilot-v2__title-wrap">
              <div className="ai-copilot-v2__title-row">
                <span className="ai-copilot-v2__title-icon" aria-hidden>
                  <i className="ri-sparkling-2-line" />
                </span>
                <h2 className="ai-copilot-v2__title">AI Copilot</h2>
              </div>
              <p className="ai-copilot-v2__subtitle">
                Ask about sales, labor, COGS, and invoices
              </p>
            </div>

            <div className="ai-copilot-v2__actions">
              <Dropdown align="end">
                <Dropdown.Toggle
                  as={Button}
                  variant="link"
                  className="ai-copilot-v2__ghost-btn"
                  id="ai-copilot-sessions-dropdown"
                >
                  <i className="ri-folder-2-line me-1" aria-hidden />
                  Sessions
                  <i className="ri-arrow-down-s-line ms-1" aria-hidden />
                </Dropdown.Toggle>

                <Dropdown.Menu
                  className="ai-copilot-v2__sessions-menu"
                  popperConfig={{ strategy: "fixed" }}
                >
                  <div className="ai-copilot-v2__sessions-menu-head">
                    <div>
                      <div className="ai-copilot-v2__sessions-head-label">
                        Active Session
                      </div>
                      <div className="ai-copilot-v2__sessions-head-title">
                        {activeSession?.title ?? "No active session"}
                      </div>
                    </div>
                    {activeSession?.isShared ? (
                      <Badge bg="warning" text="dark">
                        Shared
                      </Badge>
                    ) : null}
                  </div>

                  <div className="ai-copilot-v2__sessions-menu-actions">
                    <Button
                      size="sm"
                      variant="outline-secondary"
                      onClick={onRenameSession}
                      disabled={!activeSession}
                    >
                      Rename
                    </Button>
                    {activeSession?.isOwner ? (
                      <Button
                        size="sm"
                        variant="outline-secondary"
                        onClick={onToggleShared}
                      >
                        {activeSession.isShared ? "Unshare" : "Share"}
                      </Button>
                    ) : null}
                  </div>

                  <Dropdown.Divider />

                  {sessions.length > 0 ? (
                    sessions.map((session) => (
                      <button
                        key={session.id}
                        type="button"
                        className={`ai-copilot-v2__session-item ${
                          activeSession?.id === session.id
                            ? "ai-copilot-v2__session-item--active"
                            : ""
                        }`}
                        onClick={() => {
                          void loadSession(session.id);
                        }}
                      >
                        <div className="ai-copilot-v2__session-item-title">
                          {session.title}
                        </div>
                        <div className="ai-copilot-v2__session-item-meta">
                          {session.lastQuestion ?? "No turns yet"}
                        </div>
                      </button>
                    ))
                  ) : (
                    <div className="ai-copilot-v2__session-empty">
                      No sessions yet.
                    </div>
                  )}
                </Dropdown.Menu>
              </Dropdown>

              <Button
                className="ai-copilot-v2__new-btn"
                variant="link"
                onClick={newChat}
              >
                <i className="ri-add-line me-1" aria-hidden />
                New Chat
              </Button>
            </div>
          </header>

          <details className="ai-copilot-v2__filters">
            <summary>{scopeSummary}</summary>
            <div className="ai-copilot-v2__filters-panel">
              <div className="ai-copilot-v2__filters-row">
                <Form.Select
                  value={mode}
                  onChange={(e) =>
                    setMode(e.target.value as "fiscal" | "custom")
                  }
                  aria-label="Scope mode"
                >
                  <option value="fiscal">Fiscal</option>
                  <option value="custom">Custom</option>
                </Form.Select>

                {mode === "fiscal" ? (
                  <Fragment>
                    <Form.Select
                      value={fiscalPeriod}
                      onChange={(e) =>
                        setFiscalPeriod(e.target.value as "PTD" | "QTD" | "YTD")
                      }
                      aria-label="Fiscal period"
                    >
                      <option value="PTD">PTD</option>
                      <option value="QTD">QTD</option>
                      <option value="YTD">YTD</option>
                    </Form.Select>
                    <Form.Control
                      type="date"
                      value={asOf}
                      onChange={(e) => setAsOf(e.target.value)}
                      aria-label="As of date"
                    />
                  </Fragment>
                ) : (
                  <Fragment>
                    <Form.Control
                      type="date"
                      value={startDate}
                      onChange={(e) => setStartDate(e.target.value)}
                      aria-label="Start date"
                    />
                    <Form.Control
                      type="date"
                      value={endDate}
                      onChange={(e) => setEndDate(e.target.value)}
                      aria-label="End date"
                    />
                  </Fragment>
                )}
              </div>

              <div className="ai-copilot-v2__store-actions">
                <Button
                  size="sm"
                  variant="outline-secondary"
                  onClick={setAllStores}
                >
                  All Stores
                </Button>
                <Button
                  size="sm"
                  variant="outline-secondary"
                  onClick={setCompStores}
                >
                  Comp Only
                </Button>
                <Button
                  size="sm"
                  variant="outline-secondary"
                  onClick={clearStores}
                >
                  Clear
                </Button>
              </div>

              <div className="ai-copilot-v2__stores-grid">
                {stores.map((store) => (
                  <Form.Check
                    key={store.storeId}
                    id={`copilot-store-${store.storeId}`}
                    type="checkbox"
                    checked={selectedStoreIds.includes(store.storeId)}
                    onChange={(e) =>
                      toggleStore(store.storeId, e.target.checked)
                    }
                    label={`${store.displayName} (${store.storeKey})`}
                    className="ai-copilot-v2__store-check"
                  />
                ))}
              </div>
            </div>
          </details>

          <div className="ai-copilot-v2__thread">
            {isBootstrapping ? (
              <div className="ai-copilot-v2__empty">
                <Spinner animation="border" size="sm" className="me-2" />
                Loading your copilot context...
              </div>
            ) : null}

            {!isBootstrapping && activeSession?.turns?.length
              ? activeSession.turns.map((turn) => {
                  const chart = chartConfigForTurn(turn);
                  const rows = turn.table.rows.slice(0, 5);
                  const hasRows =
                    turn.table.columns.length > 0 && rows.length > 0;
                  const isLatestTurn = lastTurn?.id === turn.id;
                  return (
                    <article
                      key={`${turn.id}-${turn.turnNo}`}
                      className="ai-copilot-v2__turn"
                      ref={
                        isLatestTurn
                          ? (node) => {
                              newestTurnRef.current = node;
                            }
                          : null
                      }
                    >
                      <div className="ai-copilot-v2__question-row">
                        <div className="ai-copilot-v2__question-bubble">
                          {turn.question}
                        </div>
                      </div>

                      <div className="ai-copilot-v2__answer-card">
                        {turn.answer}
                      </div>

                      {turn.insights.length > 0 ? (
                        <div className="ai-copilot-v2__insights-card">
                          <div className="ai-copilot-v2__insights-title">
                            <i className="ri-lightbulb-line" aria-hidden />{" "}
                            Insights
                          </div>
                          <ul>
                            {turn.insights.map((insight, idx) => (
                              <li key={`${turn.id}-insight-${idx}`}>
                                {insight}
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : null}

                      {chart ? (
                        <div className="ai-copilot-v2__chart-card">
                          <div className="ai-copilot-v2__chart-title">
                            {turn.chart?.title}
                          </div>
                          <SpkApexcharts
                            chartOptions={chart.options}
                            chartSeries={chart.series}
                            type={turn.chart?.type ?? "bar"}
                            height={260}
                          />
                        </div>
                      ) : null}

                      {hasRows ? (
                        <div className="ai-copilot-v2__table-card">
                          <div className="ai-copilot-v2__table-head">
                            <i className="ri-table-line" aria-hidden />
                            <span>{turn.table.rows.length} rows</span>
                          </div>
                          <div className="table-responsive">
                            <Table
                              size="sm"
                              className="ai-copilot-v2__table mb-0"
                            >
                              <thead>
                                <tr>
                                  {turn.table.columns.map((column) => (
                                    <th key={`${turn.id}-${column}`}>
                                      {column}
                                    </th>
                                  ))}
                                </tr>
                              </thead>
                              <tbody>
                                {rows.map((row, rowIdx) => (
                                  <tr key={`${turn.id}-row-${rowIdx}`}>
                                    {turn.table.columns.map((column) => (
                                      <td
                                        key={`${turn.id}-${rowIdx}-${column}`}
                                      >
                                        {formatCell(row[column])}
                                      </td>
                                    ))}
                                  </tr>
                                ))}
                              </tbody>
                            </Table>
                          </div>
                        </div>
                      ) : (
                        <div className="ai-copilot-v2__no-table">
                          No tabular rows returned.
                        </div>
                      )}

                      <button
                        type="button"
                        className="ai-copilot-v2__sql-toggle"
                        onClick={() =>
                          setExpandedSqlTurnId((prev) =>
                            prev === turn.id ? null : turn.id,
                          )
                        }
                      >
                        <i className="ri-code-box-line" aria-hidden />
                        View SQL
                      </button>

                      {expandedSqlTurnId === turn.id ? (
                        <pre className="ai-copilot-v2__sql-block">
                          {turn.sql}
                        </pre>
                      ) : null}
                    </article>
                  );
                })
              : null}

            {!isBootstrapping && !activeSession?.turns?.length ? (
              <div className="ai-copilot-v2__empty">
                Ask your first question to start a session.
              </div>
            ) : null}
          </div>

          {recommendedFollowUps.length > 0 ? (
            <div className="ai-copilot-v2__chips">
              {recommendedFollowUps.map((followUp) => (
                <button
                  key={followUp}
                  type="button"
                  className="ai-copilot-v2__chip"
                  onClick={() => {
                    pendingAutoFocusRef.current = true;
                    void submitQuestion(followUp);
                  }}
                  disabled={isSubmitting}
                >
                  {followUp}
                </button>
              ))}
            </div>
          ) : null}

          <div className="ai-copilot-v2__composer-wrap">
            <div className="ai-copilot-v2__composer">
              <Form.Control
                as="textarea"
                rows={1}
                placeholder="Ask about sales, labor, invoices..."
                value={draftQuestion}
                onChange={(e) => setDraftQuestion(e.target.value)}
                onKeyDown={(e) => {
                  void onComposerKeyDown(e);
                }}
                className="ai-copilot-v2__composer-input"
              />
              <Button
                className="ai-copilot-v2__send"
                onClick={() => {
                  void onAsk();
                }}
                disabled={isSubmitting || !draftQuestion.trim()}
                aria-label="Send prompt"
              >
                {isSubmitting ? (
                  <Spinner animation="border" size="sm" />
                ) : (
                  <i className="ri-send-plane-fill" aria-hidden />
                )}
              </Button>
            </div>
            <p className="ai-copilot-v2__disclaimer">
              AI Copilot uses your store data to answer questions. Always verify
              critical business decisions.
            </p>
          </div>
        </div>
      </section>
    </Fragment>
  );
}
