import Link from "next/link";
import { useRouter } from "next/router";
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
  Row,
  Spinner,
  Table,
} from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";
import {
  getInvoiceAdminStore,
  saveInvoiceAdminStoreRate,
  updateInvoiceAdminStoreRate,
} from "@/src/features/franchiseeInvoices/api/franchiseeInvoicesApi";
import type {
  InvoiceAdminRatePeriod,
  InvoiceAdminStoreDetail,
} from "@/src/features/franchiseeInvoices/api/types";
import { useRequireAnalyticsModule } from "@/src/lib/auth/useRequireAnalyticsModule";

type RateKind = "royalty" | "adFund";
type NewRateEndMode = "untilChanged" | "specific";

type NewRateForm = {
  effectiveStartDate: string;
  effectiveEndMode: NewRateEndMode;
  effectiveEndDate: string;
  ratePct: string;
};

type EditingRate = {
  rateId: number;
  kind: RateKind;
  effectiveStartDate: string;
  effectiveEndDate: string;
  ratePct: string;
};

function todayYmd(): string {
  const d = new Date();
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function newRateForm(ratePct = ""): NewRateForm {
  return {
    effectiveStartDate: todayYmd(),
    effectiveEndMode: "untilChanged",
    effectiveEndDate: "",
    ratePct,
  };
}

function fmtRate(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  return `${(value * 100).toFixed(2)}%`;
}

function fmtRateBps(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  return `${(value / 100).toFixed(2)}%`;
}

function toPctInput(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value))
    return "";
  return (value * 100).toFixed(2);
}

function pctInputToNumber(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function kindLabel(kind: RateKind) {
  return kind === "royalty" ? "Royalty" : "Ad Fund";
}

function fmtEndDate(value: string | null | undefined): string {
  if (!value) return "—";
  return value === "9999-12-31" ? "Open" : value;
}

function fmtDateTime(value: string | null | undefined): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString();
}

function fmtAuditValue(input: {
  start: string | null;
  end: string | null;
  rateBps: number | null;
}): string {
  if (!input.start && !input.end && input.rateBps === null) return "—";
  return `${input.start ?? "—"} → ${fmtEndDate(input.end)} · ${fmtRateBps(
    input.rateBps,
  )}`;
}

function StoreRoyaltyRatePage() {
  const { checking } = useRequireAnalyticsModule("franchisee-invoices", {
    brandOverride: "rusty_taco",
    requiredBrand: "rusty_taco",
    requiredCapability: "rusty.plum.admin",
  });
  const router = useRouter();
  const storeId = useMemo(() => {
    const raw = router.query.storeId;
    const value = Array.isArray(raw) ? raw[0] : raw;
    const parsed = Number.parseInt(String(value ?? ""), 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }, [router.query.storeId]);

  const [store, setStore] = useState<InvoiceAdminStoreDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingKind, setSavingKind] = useState<RateKind | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [newRateForms, setNewRateForms] = useState<
    Record<RateKind, NewRateForm>
  >({
    royalty: newRateForm(),
    adFund: newRateForm(),
  });
  const [editingRate, setEditingRate] = useState<EditingRate | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  const loadStore = useCallback(async () => {
    if (!storeId) return;
    setLoading(true);
    setError(null);
    try {
      const payload = await getInvoiceAdminStore(storeId);
      setStore(payload.store);
      setNewRateForms((prev) => ({
        royalty: {
          ...prev.royalty,
          ratePct: toPctInput(payload.store.royaltyRate),
        },
        adFund: {
          ...prev.adFund,
          ratePct: toPctInput(payload.store.adFundRate),
        },
      }));
    } catch (err) {
      const detail = err instanceof Error ? err.message : "unknown error";
      setError(`Failed to load rate setup: ${detail}`);
    } finally {
      setLoading(false);
    }
  }, [storeId]);

  useEffect(() => {
    if (checking || !storeId) return;
    void loadStore();
  }, [checking, loadStore, storeId]);

  const updateNewRateForm = useCallback(
    (kind: RateKind, patch: Partial<NewRateForm>) => {
      setNewRateForms((prev) => ({
        ...prev,
        [kind]: { ...prev[kind], ...patch },
      }));
    },
    [],
  );

  const saveNewRate = useCallback(
    async (kind: RateKind) => {
      if (!storeId) return;
      const form = newRateForms[kind];
      const rate = pctInputToNumber(form.ratePct);
      if (rate === null) {
        setError(`Enter a valid ${kindLabel(kind).toLowerCase()} rate.`);
        return;
      }
      if (!form.effectiveStartDate) {
        setError("Effective start date is required.");
        return;
      }
      const effectiveEndDate =
        form.effectiveEndMode === "specific" ? form.effectiveEndDate : null;
      if (form.effectiveEndMode === "specific" && !effectiveEndDate) {
        setError("Effective end date is required for a specific end date.");
        return;
      }
      if (
        effectiveEndDate !== null &&
        form.effectiveStartDate > effectiveEndDate
      ) {
        setError("End date must be on or after start date.");
        return;
      }
      setSavingKind(kind);
      setError(null);
      setMessage(null);
      try {
        const payload = await saveInvoiceAdminStoreRate(storeId, {
          kind,
          effectiveStartDate: form.effectiveStartDate,
          effectiveEndDate,
          rate,
        });
        setStore(payload.store);
        setNewRateForms((prev) => ({
          ...prev,
          [kind]: {
            ...prev[kind],
            ratePct:
              kind === "royalty"
                ? toPctInput(payload.store.royaltyRate)
                : toPctInput(payload.store.adFundRate),
          },
        }));
        setEditingRate(null);
        setMessage(`${kindLabel(kind)} period saved.`);
      } catch (err) {
        const detail = err instanceof Error ? err.message : "unknown error";
        setError(`Failed to save rate period: ${detail}`);
      } finally {
        setSavingKind(null);
      }
    },
    [newRateForms, storeId],
  );

  const startEditingRate = useCallback((rate: InvoiceAdminRatePeriod) => {
    setError(null);
    setMessage(null);
    setEditingRate({
      rateId: rate.rateId,
      kind: rate.kind,
      effectiveStartDate: rate.effectiveStartDate,
      effectiveEndDate: rate.effectiveEndDate,
      ratePct: (rate.rateDecimal * 100).toFixed(2),
    });
  }, []);

  const saveEditedRate = useCallback(async () => {
    if (!storeId || !editingRate) return;
    const rate = pctInputToNumber(editingRate.ratePct);
    if (rate === null) {
      setError("Enter a valid non-negative rate.");
      return;
    }
    if (!editingRate.effectiveStartDate || !editingRate.effectiveEndDate) {
      setError("Start and end dates are required.");
      return;
    }
    if (editingRate.effectiveStartDate > editingRate.effectiveEndDate) {
      setError("End date must be on or after start date.");
      return;
    }

    setSavingEdit(true);
    setError(null);
    setMessage(null);
    try {
      const payload = await updateInvoiceAdminStoreRate(
        storeId,
        editingRate.kind,
        editingRate.rateId,
        {
          effectiveStartDate: editingRate.effectiveStartDate,
          effectiveEndDate: editingRate.effectiveEndDate,
          rate,
        },
      );
      setStore(payload.store);
      setEditingRate(null);
      setMessage("Rate period updated and audit log saved.");
    } catch (err) {
      const detail = err instanceof Error ? err.message : "unknown error";
      setError(`Failed to update rate period: ${detail}`);
    } finally {
      setSavingEdit(false);
    }
  }, [editingRate, storeId]);

  if (checking) return null;

  return (
    <Fragment>
      <Seo title="Store Royalty Rate Setup" />

      <div className="d-flex align-items-center justify-content-between page-header-breadcrumb flex-wrap gap-2 mb-4">
        <div>
          <h1 className="page-title fw-semibold fs-20 mb-1">
            Store Royalty / Ad Fund Setup
          </h1>
          <div className="text-muted fs-13">
            {store
              ? `#${store.storeKey} · ${store.displayName}`
              : "Configure store-specific billing rate periods."}
          </div>
        </div>
        <Link
          href="/app/analytics/franchisee-invoices"
          className="btn btn-outline-secondary btn-sm"
        >
          Back to Invoice Admin
        </Link>
      </div>

      {error ? <Alert variant="danger">{error}</Alert> : null}
      {message ? <Alert variant="success">{message}</Alert> : null}

      {loading ? (
        <Card className="custom-card">
          <Card.Body className="text-center text-muted py-5">
            <Spinner animation="border" size="sm" className="me-2" />
            Loading rate setup...
          </Card.Body>
        </Card>
      ) : !store ? (
        <Alert variant="warning">Store not found.</Alert>
      ) : (
        <Row className="g-3">
          <Col lg={4}>
            <Card className="custom-card h-100">
              <Card.Header>
                <Card.Title className="mb-0">Current Rates</Card.Title>
              </Card.Header>
              <Card.Body>
                <div className="mb-3">
                  <div className="text-muted fs-12">Store</div>
                  <div className="fw-semibold">
                    #{store.storeKey} · {store.displayName}
                  </div>
                </div>
                <div className="mb-3">
                  <div className="text-muted fs-12">Franchisee</div>
                  <div className="fw-semibold">
                    {store.franchiseeName ?? "—"}
                  </div>
                </div>
                <Row>
                  <Col>
                    <div className="text-muted fs-12">Royalty</div>
                    <div className="fs-4 fw-semibold">
                      {fmtRate(store.royaltyRate)}
                    </div>
                  </Col>
                  <Col>
                    <div className="text-muted fs-12">Ad Fund</div>
                    <div className="fs-4 fw-semibold">
                      {fmtRate(store.adFundRate)}
                    </div>
                  </Col>
                </Row>
              </Card.Body>
            </Card>
          </Col>

          <Col lg={8}>
            <Row className="g-3 mb-3">
              {(["royalty", "adFund"] as RateKind[]).map((kind) => {
                const form = newRateForms[kind];
                const savingThisKind = savingKind === kind;
                return (
                  <Col md={6} key={kind}>
                    <Card className="custom-card h-100">
                      <Card.Header>
                        <Card.Title className="mb-0">
                          Add {kindLabel(kind)} Period
                        </Card.Title>
                      </Card.Header>
                      <Card.Body>
                        <Row className="g-3">
                          <Col xs={12}>
                            <Form.Label>Effective Start</Form.Label>
                            <Form.Control
                              type="date"
                              value={form.effectiveStartDate}
                              onChange={(e) =>
                                updateNewRateForm(kind, {
                                  effectiveStartDate: e.target.value,
                                })
                              }
                            />
                          </Col>
                          <Col xs={12}>
                            <Form.Label>{kindLabel(kind)} %</Form.Label>
                            <Form.Control
                              value={form.ratePct}
                              onChange={(e) =>
                                updateNewRateForm(kind, {
                                  ratePct: e.target.value,
                                })
                              }
                              placeholder={kind === "royalty" ? "5.00" : "2.00"}
                            />
                          </Col>
                          <Col xs={12}>
                            <Form.Label>End Date</Form.Label>
                            <Form.Select
                              value={form.effectiveEndMode}
                              onChange={(e) =>
                                updateNewRateForm(kind, {
                                  effectiveEndMode: e.target
                                    .value as NewRateEndMode,
                                })
                              }
                            >
                              <option value="untilChanged">
                                Until changed rate (default)
                              </option>
                              <option value="specific">
                                Specific end date
                              </option>
                            </Form.Select>
                          </Col>
                          {form.effectiveEndMode === "specific" ? (
                            <Col xs={12}>
                              <Form.Label>Effective End</Form.Label>
                              <Form.Control
                                type="date"
                                value={form.effectiveEndDate}
                                onChange={(e) =>
                                  updateNewRateForm(kind, {
                                    effectiveEndDate: e.target.value,
                                  })
                                }
                              />
                            </Col>
                          ) : null}
                          <Col xs={12}>
                            <Button
                              className="w-100"
                              variant="secondary"
                              onClick={() => void saveNewRate(kind)}
                              disabled={savingKind !== null}
                            >
                              {savingThisKind ? (
                                <Spinner animation="border" size="sm" />
                              ) : (
                                `Save ${kindLabel(kind)}`
                              )}
                            </Button>
                          </Col>
                        </Row>
                        <div className="text-muted fs-12 mt-3">
                          Default end date means open-ended until another{" "}
                          {kindLabel(kind).toLowerCase()} rate is added.
                        </div>
                      </Card.Body>
                    </Card>
                  </Col>
                );
              })}
            </Row>

            {editingRate ? (
              <Card className="custom-card mb-3 border-warning">
                <Card.Header className="d-flex align-items-center justify-content-between">
                  <Card.Title className="mb-0">
                    Edit Existing {kindLabel(editingRate.kind)} Period
                  </Card.Title>
                  <Button
                    variant="outline-secondary"
                    size="sm"
                    onClick={() => setEditingRate(null)}
                    disabled={savingEdit}
                  >
                    Cancel
                  </Button>
                </Card.Header>
                <Card.Body>
                  <Row className="g-3 align-items-end">
                    <Col md={3}>
                      <Form.Label>Effective Start</Form.Label>
                      <Form.Control
                        type="date"
                        value={editingRate.effectiveStartDate}
                        onChange={(e) =>
                          setEditingRate((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  effectiveStartDate: e.target.value,
                                }
                              : prev,
                          )
                        }
                      />
                    </Col>
                    <Col md={3}>
                      <Form.Label>Effective End</Form.Label>
                      <Form.Control
                        type="date"
                        value={editingRate.effectiveEndDate}
                        onChange={(e) =>
                          setEditingRate((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  effectiveEndDate: e.target.value,
                                }
                              : prev,
                          )
                        }
                      />
                    </Col>
                    <Col md={3}>
                      <Form.Label>{kindLabel(editingRate.kind)} %</Form.Label>
                      <Form.Control
                        value={editingRate.ratePct}
                        onChange={(e) =>
                          setEditingRate((prev) =>
                            prev ? { ...prev, ratePct: e.target.value } : prev,
                          )
                        }
                        placeholder="5.00"
                      />
                    </Col>
                    <Col md={3}>
                      <Button
                        className="w-100"
                        variant="warning"
                        onClick={() => void saveEditedRate()}
                        disabled={savingEdit}
                      >
                        {savingEdit ? (
                          <Spinner animation="border" size="sm" />
                        ) : (
                          "Save Edit"
                        )}
                      </Button>
                    </Col>
                  </Row>
                  <div className="text-muted fs-12 mt-3">
                    Past periods are editable, but overlapping another period is
                    blocked. Every save writes an old → new audit record.
                  </div>
                </Card.Body>
              </Card>
            ) : null}

            <Card className="custom-card mb-3">
              <Card.Header>
                <Card.Title className="mb-0">Rate History</Card.Title>
              </Card.Header>
              <Card.Body>
                <div className="table-responsive">
                  <Table bordered hover size="sm" className="mb-0">
                    <thead>
                      <tr>
                        <th>Type</th>
                        <th>Start</th>
                        <th>End</th>
                        <th>Rate</th>
                        <th>Status</th>
                        <th>Last Modified</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {store.rates.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="text-center text-muted">
                            No rate periods yet.
                          </td>
                        </tr>
                      ) : (
                        store.rates.map((rate) => (
                          <tr
                            key={`${rate.kind}:${rate.rateId}`}
                            className={
                              editingRate?.rateId === rate.rateId &&
                              editingRate.kind === rate.kind
                                ? "table-warning"
                                : undefined
                            }
                          >
                            <td>{kindLabel(rate.kind)}</td>
                            <td>{rate.effectiveStartDate}</td>
                            <td>{fmtEndDate(rate.effectiveEndDate)}</td>
                            <td>{fmtRate(rate.rateDecimal)}</td>
                            <td>
                              {rate.isCurrent ? (
                                <Badge bg="success">Current</Badge>
                              ) : (
                                <Badge bg="secondary">Historical/Future</Badge>
                              )}
                            </td>
                            <td>
                              {rate.lastModifiedAt ? (
                                <>
                                  <div>{fmtDateTime(rate.lastModifiedAt)}</div>
                                  <div className="text-muted fs-12">
                                    {rate.lastModifiedByEmail ?? "Unknown user"}
                                  </div>
                                </>
                              ) : (
                                <span className="text-muted">Not recorded</span>
                              )}
                            </td>
                            <td className="text-end">
                              <Button
                                size="sm"
                                variant="outline-primary"
                                onClick={() => startEditingRate(rate)}
                              >
                                Edit
                              </Button>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </Table>
                </div>
              </Card.Body>
            </Card>

            <Card className="custom-card">
              <Card.Header>
                <Card.Title className="mb-0">Rate Change Log</Card.Title>
              </Card.Header>
              <Card.Body>
                <div className="table-responsive">
                  <Table bordered hover size="sm" className="mb-0">
                    <thead>
                      <tr>
                        <th>Changed At</th>
                        <th>User</th>
                        <th>Action</th>
                        <th>Type</th>
                        <th>Old</th>
                        <th>New</th>
                      </tr>
                    </thead>
                    <tbody>
                      {store.rateAudit.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="text-center text-muted">
                            No audited rate changes yet.
                          </td>
                        </tr>
                      ) : (
                        store.rateAudit.map((entry) => (
                          <tr key={entry.id}>
                            <td>{fmtDateTime(entry.changedAt)}</td>
                            <td>{entry.changedByEmail ?? "Unknown user"}</td>
                            <td className="text-capitalize">{entry.action}</td>
                            <td>{kindLabel(entry.kind)}</td>
                            <td>
                              {fmtAuditValue({
                                start: entry.oldEffectiveStartDate,
                                end: entry.oldEffectiveEndDate,
                                rateBps: entry.oldRateBps,
                              })}
                            </td>
                            <td>
                              {fmtAuditValue({
                                start: entry.newEffectiveStartDate,
                                end: entry.newEffectiveEndDate,
                                rateBps: entry.newRateBps,
                              })}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </Table>
                </div>
              </Card.Body>
            </Card>
          </Col>
        </Row>
      )}
    </Fragment>
  );
}

StoreRoyaltyRatePage.layout = "ContentLayout";

export default StoreRoyaltyRatePage;
