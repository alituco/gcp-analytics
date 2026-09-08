import React, { Fragment, useRef, useState } from "react";
import {
  Alert,
  Badge,
  Button,
  Card,
  Col,
  Form,
  InputGroup,
  Row,
  Spinner,
  Table,
} from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";
import { getBrandName } from "@/src/lib/auth/brandSelection";

import Box from "./Box";
import {
  hasProfileData,
  type StoreProfileDraft,
  useStoreProfiles,
} from "../hooks/useStoreProfiles";

// Tag colour palette — cycles through these for visual variety
const TAG_COLORS = [
  "#7c3aed",
  "#0284c7",
  "#0d9488",
  "#d97706",
  "#dc2626",
  "#7c3aed",
  "#2563eb",
  "#059669",
  "#b45309",
  "#9333ea",
];
function tagColor(tag: string): string {
  let hash = 0;
  for (let i = 0; i < tag.length; i++)
    hash = tag.charCodeAt(i) + ((hash << 5) - hash);
  return TAG_COLORS[Math.abs(hash) % TAG_COLORS.length];
}

const RATE_PERCENT_FORMATTER = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});

function formatRatePercent(rateBps: number): string {
  return `${RATE_PERCENT_FORMATTER.format(rateBps / 100)}%`;
}

function formatRateDate(value: string | null): string {
  if (!value) return "Open-ended";
  const [year, month, day] = value.split("-").map(Number);
  if (!year || !month || !day) return value;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

export default function StoreProfilesDashboard() {
  const [tagInput, setTagInput] = useState("");
  const tagInputRef = useRef<HTMLInputElement>(null);

  const {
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
  } = useStoreProfiles();

  const ratePeriods = [...(selectedProfile?.ratePeriods ?? [])].sort((a, b) => {
    if (a.status !== b.status) return a.status === "current" ? -1 : 1;
    const dateOrder = a.effectiveStartDate.localeCompare(b.effectiveStartDate);
    if (dateOrder !== 0) return dateOrder;
    return a.kind === b.kind ? 0 : a.kind === "royalty" ? -1 : 1;
  });

  return (
    <Fragment>
      <Seo title="Store Profiles" />

      <Box className="store-profiles-shell">
        <Box className="hero-panel mb-4">
          <Box>
            <h1 className="hero-title mb-1">Store Profile Studio</h1>
            <p className="hero-subtitle mb-0">
              View site details and organize stores with reusable tags.
            </p>
          </Box>
          <Badge bg="light" text="dark" className="brand-pill">
            {headerBrandLabel}
          </Badge>
        </Box>

        <Card className="custom-card mb-3">
          <Card.Body className="d-flex flex-wrap gap-3 align-items-end">
            {brands.length > 1 ? (
              <Box sx={{ minWidth: 220 }}>
                <Form.Label className="text-muted mb-1">Brand</Form.Label>
                <Form.Select
                  value={selectedBrandKey}
                  onChange={(e) => {
                    const next = e.target.value;
                    selectBrand(next);
                  }}
                >
                  {brands.map((brand) => (
                    <option key={brand} value={brand}>
                      {getBrandName(brand)}
                    </option>
                  ))}
                </Form.Select>
              </Box>
            ) : (
              <Box>
                <Form.Label className="text-muted mb-1">Brand</Form.Label>
                <Box className="fw-semibold">
                  {selectedBrandKey ? getBrandName(selectedBrandKey) : "-"}
                </Box>
              </Box>
            )}

            <Box className="flex-grow-1" sx={{ minWidth: 260 }}>
              <Form.Label className="text-muted mb-1">Search Stores</Form.Label>
              <InputGroup>
                <InputGroup.Text>
                  <i className="ri-search-line"></i>
                </InputGroup.Text>
                <Form.Control
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search by name, number, address, RE type..."
                />
              </InputGroup>
            </Box>
          </Card.Body>
        </Card>

        {brandError ? <Alert variant="danger">{brandError}</Alert> : null}

        <Row className="g-3">
          <Col xl={4} lg={5}>
            <Card className="custom-card h-100">
              <Card.Header className="d-flex justify-content-between align-items-center">
                <Card.Title className="mb-0">Stores</Card.Title>
                {loadingProfiles ? (
                  <Spinner animation="border" size="sm" />
                ) : (
                  <Badge bg="secondary">{filteredProfiles.length}</Badge>
                )}
              </Card.Header>
              <Card.Body className="p-0 store-list-scroll">
                {loadingBrands || loadingProfiles ? (
                  <Box className="p-4 text-center text-muted">
                    Loading stores...
                  </Box>
                ) : profilesError ? (
                  <Box className="p-4">
                    <Alert variant="danger" className="mb-0">
                      {profilesError}
                    </Alert>
                  </Box>
                ) : filteredProfiles.length === 0 ? (
                  <Box className="p-4 text-center text-muted">
                    No stores match this filter.
                  </Box>
                ) : (
                  filteredProfiles.map((profile) => {
                    const active = profile.storeId === selectedStoreId;
                    const complete = hasProfileData(profile);
                    return (
                      <button
                        type="button"
                        key={profile.storeId}
                        className={`store-row ${active ? "active" : ""}`}
                        onClick={() => setSelectedStoreId(profile.storeId)}
                      >
                        <Box className="d-flex align-items-start justify-content-between gap-2">
                          <Box>
                            <Box className="fw-semibold">
                              {profile.displayName}
                            </Box>
                            <Box className="text-muted fs-12">
                              Store #{profile.storeKey}
                            </Box>
                          </Box>
                          <Badge bg={complete ? "success" : "secondary"}>
                            {complete ? "Configured" : "Empty"}
                          </Badge>
                        </Box>
                      </button>
                    );
                  })
                )}
              </Card.Body>
            </Card>
          </Col>

          <Col xl={8} lg={7}>
            <Card className="custom-card h-100">
              <Card.Header className="d-flex flex-wrap justify-content-between gap-2 align-items-center">
                <Box>
                  <Card.Title className="mb-0">
                    {selectedProfile
                      ? `${selectedProfile.displayName} (#${selectedProfile.storeKey})`
                      : "Store Details"}
                  </Card.Title>
                  {selectedProfile?.updatedAt ? (
                    <Box className="text-muted fs-12 mt-1">
                      Last updated:{" "}
                      {new Date(selectedProfile.updatedAt).toLocaleString()}
                    </Box>
                  ) : null}
                </Box>
                <Box className="d-flex gap-2">
                  <Button
                    variant="light"
                    disabled={!selectedProfile || !dirty || saving}
                    onClick={onReset}
                  >
                    Reset
                  </Button>
                  <Button
                    variant="primary"
                    disabled={!selectedProfile || !canSave || saving}
                    onClick={onSave}
                  >
                    {saving ? "Saving..." : "Save Changes"}
                  </Button>
                </Box>
              </Card.Header>

              <Card.Body>
                {!selectedProfile ? (
                  <Box className="text-center text-muted py-5">
                    Select a store to edit its profile.
                  </Box>
                ) : (
                  <Form>
                    {!canEdit ? (
                      <Alert variant="info">
                        {canEditTags
                          ? "Store details and financial rates are read-only. You can still add or remove tags."
                          : "Read-only mode: only admins can edit store profiles."}
                      </Alert>
                    ) : null}
                    {saveMessage ? (
                      <Alert variant="success">{saveMessage}</Alert>
                    ) : null}
                    {saveError ? (
                      <Alert variant="danger">{saveError}</Alert>
                    ) : null}

                    <fieldset disabled={!canEdit || saving}>
                      <Row className="g-3">
                        <Col md={12}>
                          <Form.Label>Address</Form.Label>
                          <Form.Control
                            value={draft.address}
                            onChange={(e) =>
                              setDraft((prev) => ({
                                ...prev,
                                address: e.target.value,
                              }))
                            }
                            placeholder="Street address"
                          />
                        </Col>

                        <Col md={6}>
                          <Form.Label>Area (SqFt)</Form.Label>
                          <Form.Control
                            type="number"
                            min={0}
                            value={draft.areaSqft}
                            onChange={(e) =>
                              setDraft((prev) => ({
                                ...prev,
                                areaSqft: e.target.value,
                              }))
                            }
                            placeholder="e.g. 2400"
                          />
                        </Col>

                        <Col md={6}>
                          <Form.Label>Real Estate Type</Form.Label>
                          <Form.Select
                            value={draft.realEstateType}
                            onChange={(e) =>
                              setDraft((prev) => ({
                                ...prev,
                                realEstateType: e.target.value,
                              }))
                            }
                          >
                            <option value="">Select...</option>
                            {estateOptions.map((option) => (
                              <option key={option} value={option}>
                                {option}
                              </option>
                            ))}
                          </Form.Select>
                        </Col>

                        {selectedBrandKey === "dunn_brothers" ? (
                          <Col md={6}>
                            <Form.Label>Drive Through</Form.Label>
                            <Form.Select
                              value={draft.hasDriveThrough}
                              onChange={(e) =>
                                setDraft((prev) => ({
                                  ...prev,
                                  hasDriveThrough: e.target
                                    .value as StoreProfileDraft["hasDriveThrough"],
                                }))
                              }
                            >
                              <option value="">Unknown</option>
                              <option value="true">Yes</option>
                              <option value="false">No</option>
                            </Form.Select>
                          </Col>
                        ) : (
                          <Col md={6}>
                            <Form.Label>Service / Full Bar</Form.Label>
                            <Form.Select
                              value={draft.serviceBarModel}
                              onChange={(e) =>
                                setDraft((prev) => ({
                                  ...prev,
                                  serviceBarModel: e.target.value,
                                }))
                              }
                            >
                              <option value="">Select...</option>
                              {serviceOptions.map((option) => (
                                <option key={option} value={option}>
                                  {option}
                                </option>
                              ))}
                            </Form.Select>
                          </Col>
                        )}

                        <Col md={6}>
                          <Form.Label>Patio</Form.Label>
                          <Form.Select
                            value={draft.hasPatio}
                            onChange={(e) =>
                              setDraft((prev) => ({
                                ...prev,
                                hasPatio: e.target
                                  .value as StoreProfileDraft["hasPatio"],
                              }))
                            }
                          >
                            <option value="">Unknown</option>
                            <option value="true">Yes</option>
                            <option value="false">No</option>
                          </Form.Select>
                        </Col>

                        <Col md={6}>
                          <Form.Label>Parking Spots (Count)</Form.Label>
                          <Form.Control
                            type="number"
                            min={0}
                            value={draft.parkingSpotsCount}
                            onChange={(e) =>
                              setDraft((prev) => ({
                                ...prev,
                                parkingSpotsCount: e.target.value,
                              }))
                            }
                            placeholder="e.g. 30"
                          />
                        </Col>

                        <Col md={6}>
                          <Form.Label>Parking Spots (Raw)</Form.Label>
                          <Form.Control
                            value={draft.parkingSpotsRaw}
                            onChange={(e) =>
                              setDraft((prev) => ({
                                ...prev,
                                parkingSpotsRaw: e.target.value,
                              }))
                            }
                            placeholder="e.g. 30+"
                          />
                        </Col>

                        <Col md={6}>
                          <Form.Label>Seats (Interior)</Form.Label>
                          <Form.Control
                            type="number"
                            min={0}
                            value={draft.seatsInterior}
                            onChange={(e) =>
                              setDraft((prev) => ({
                                ...prev,
                                seatsInterior: e.target.value,
                              }))
                            }
                          />
                        </Col>

                        <Col md={6}>
                          <Form.Label>Seats (Patio)</Form.Label>
                          <Form.Control
                            type="number"
                            min={0}
                            value={draft.seatsPatio}
                            onChange={(e) =>
                              setDraft((prev) => ({
                                ...prev,
                                seatsPatio: e.target.value,
                              }))
                            }
                          />
                        </Col>

                        <Col md={12}>
                          <Form.Label>Notes</Form.Label>
                          <Form.Control
                            as="textarea"
                            rows={4}
                            value={draft.notes}
                            onChange={(e) =>
                              setDraft((prev) => ({
                                ...prev,
                                notes: e.target.value,
                              }))
                            }
                            placeholder="Optional site notes"
                          />
                        </Col>

                        {/* ── Financial Rates ─────────────────────────── */}
                        <Col md={6}>
                          <Form.Label>Royalty Rate (%)</Form.Label>
                          <Form.Control
                            type="number"
                            step="0.1"
                            min="0"
                            max="50"
                            value={draft.royaltyRate}
                            onChange={(e) =>
                              setDraft((prev) => ({
                                ...prev,
                                royaltyRate: e.target.value,
                              }))
                            }
                            placeholder="e.g. 5.0"
                          />
                          <Form.Text className="text-muted">
                            Stored with effective-date history.
                          </Form.Text>
                        </Col>

                        <Col md={6}>
                          <Form.Label>Ad Fund Rate (%)</Form.Label>
                          <Form.Control
                            type="number"
                            step="0.1"
                            min="0"
                            max="50"
                            value={draft.adFundRate}
                            onChange={(e) =>
                              setDraft((prev) => ({
                                ...prev,
                                adFundRate: e.target.value,
                              }))
                            }
                            placeholder="e.g. 2.0"
                          />
                          <Form.Text className="text-muted">
                            Stored with effective-date history.
                          </Form.Text>
                        </Col>

                        <Col md={6}>
                          <Form.Label>Rate Effective Date</Form.Label>
                          <Form.Control
                            type="date"
                            value={draft.rateEffectiveDate}
                            onChange={(e) =>
                              setDraft((prev) => ({
                                ...prev,
                                rateEffectiveDate: e.target.value,
                              }))
                            }
                          />
                          <Form.Text className="text-muted">
                            Any rate changes apply starting this date.
                          </Form.Text>
                        </Col>

                        <Col md={12}>
                          <section className="rate-schedule-section">
                            <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-2">
                              <div>
                                <div className="fw-semibold">
                                  Saved Rate Schedule
                                </div>
                                <div className="text-muted fs-12">
                                  Current rates and future changes already on
                                  file.
                                </div>
                              </div>
                              <Badge bg="light" text="dark" className="border">
                                {ratePeriods.length}{" "}
                                {ratePeriods.length === 1 ? "rate" : "rates"}
                              </Badge>
                            </div>

                            {ratePeriods.length === 0 ? (
                              <div className="rate-schedule-empty text-muted">
                                No current or scheduled rates are saved for this
                                store.
                              </div>
                            ) : (
                              <Table
                                responsive
                                size="sm"
                                className="rate-schedule-table align-middle mb-0"
                              >
                                <thead>
                                  <tr>
                                    <th>Rate Type</th>
                                    <th>Rate</th>
                                    <th>Effective</th>
                                    <th>Ends</th>
                                    <th className="text-end">Status</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {ratePeriods.map((period) => (
                                    <tr
                                      key={`${period.kind}-${period.effectiveStartDate}`}
                                    >
                                      <td className="fw-semibold">
                                        {period.kind === "royalty"
                                          ? "Royalty"
                                          : "Ad Fund"}
                                      </td>
                                      <td>
                                        {formatRatePercent(period.rateBps)}
                                      </td>
                                      <td>
                                        {formatRateDate(
                                          period.effectiveStartDate,
                                        )}
                                      </td>
                                      <td>
                                        {formatRateDate(
                                          period.effectiveEndDate,
                                        )}
                                      </td>
                                      <td className="text-end">
                                        <Badge
                                          bg={
                                            period.status === "current"
                                              ? "success"
                                              : "primary"
                                          }
                                        >
                                          {period.status === "current"
                                            ? "Current"
                                            : "Scheduled"}
                                        </Badge>
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </Table>
                            )}
                          </section>
                        </Col>
                      </Row>
                    </fieldset>

                    <fieldset
                      className="mt-3"
                      disabled={!canEditTags || saving}
                    >
                      <Row className="g-3">
                        {/* ── Tag Editor ──────────────────────────────── */}
                        <Col md={12}>
                          <Form.Label>
                            Tags
                            <span className="text-muted fs-12 ms-2 fw-normal">
                              Used as filters across all dashboards
                            </span>
                          </Form.Label>

                          {/* Existing tag pills */}
                          <div className="tag-pill-container mb-2">
                            {draft.tags.map((tag, i) => (
                              <span
                                key={`${tag}-${i}`}
                                className="tag-pill"
                                style={{ background: tagColor(tag) }}
                              >
                                {tag}
                                {canEditTags && !saving && (
                                  <button
                                    type="button"
                                    className="tag-pill-remove"
                                    aria-label={`Remove tag ${tag}`}
                                    onClick={() =>
                                      setDraft((prev) => ({
                                        ...prev,
                                        tags: prev.tags.filter(
                                          (_, idx) => idx !== i,
                                        ),
                                      }))
                                    }
                                  >
                                    ×
                                  </button>
                                )}
                              </span>
                            ))}
                            {draft.tags.length === 0 && (
                              <span className="text-muted fs-12">
                                No tags yet
                              </span>
                            )}
                          </div>

                          {/* Tag input */}
                          {canEditTags && !saving && (
                            <>
                              <InputGroup style={{ maxWidth: 320 }}>
                                <Form.Control
                                  ref={tagInputRef}
                                  value={tagInput}
                                  onChange={(e) => setTagInput(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter" || e.key === ",") {
                                      e.preventDefault();
                                      const trimmed = tagInput
                                        .trim()
                                        .replace(/,/g, "");
                                      if (
                                        trimmed &&
                                        trimmed.length <= 50 &&
                                        !draft.tags.includes(trimmed)
                                      ) {
                                        setDraft((prev) => ({
                                          ...prev,
                                          tags: [...prev.tags, trimmed],
                                        }));
                                      }
                                      setTagInput("");
                                    }
                                    if (
                                      e.key === "Backspace" &&
                                      !tagInput &&
                                      draft.tags.length > 0
                                    ) {
                                      setDraft((prev) => ({
                                        ...prev,
                                        tags: prev.tags.slice(0, -1),
                                      }));
                                    }
                                  }}
                                  placeholder="Type a tag, press Enter or comma"
                                  maxLength={51}
                                />
                                <Button
                                  variant="outline-secondary"
                                  onClick={() => {
                                    const trimmed = tagInput.trim();
                                    if (
                                      trimmed &&
                                      trimmed.length <= 50 &&
                                      !draft.tags.includes(trimmed)
                                    ) {
                                      setDraft((prev) => ({
                                        ...prev,
                                        tags: [...prev.tags, trimmed],
                                      }));
                                    }
                                    setTagInput("");
                                    tagInputRef.current?.focus();
                                  }}
                                  disabled={!tagInput.trim()}
                                >
                                  Add
                                </Button>
                              </InputGroup>
                              {/* Existing-tag suggestion chips */}
                              {allExistingTags.length > 0 && (
                                <div className="tag-suggestions mt-2">
                                  <span className="text-muted fs-12 me-1">
                                    Quick add:
                                  </span>
                                  {allExistingTags
                                    .filter((t) => !draft.tags.includes(t))
                                    .map((t) => (
                                      <button
                                        key={t}
                                        type="button"
                                        className="tag-suggestion-chip"
                                        style={{
                                          borderColor: tagColor(t),
                                          color: tagColor(t),
                                        }}
                                        onClick={() => {
                                          setDraft((prev) => ({
                                            ...prev,
                                            tags: [...prev.tags, t],
                                          }));
                                          tagInputRef.current?.focus();
                                        }}
                                      >
                                        + {t}
                                      </button>
                                    ))}
                                </div>
                              )}
                            </>
                          )}
                        </Col>
                      </Row>
                    </fieldset>
                  </Form>
                )}
              </Card.Body>
            </Card>
          </Col>
        </Row>
      </Box>

      <style jsx>{`
        .store-profiles-shell {
          padding-bottom: 1rem;
        }
        .hero-panel {
          padding: 1rem 1.2rem;
          border-radius: 16px;
          border: 1px solid var(--default-border, #e5e7eb);
          background: var(--custom-white, #ffffff);
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 1rem;
        }
        .hero-title {
          font-size: 1.25rem;
          font-weight: 700;
          color: inherit;
        }
        .hero-subtitle {
          color: var(--text-muted, #64748b);
          font-size: 0.9rem;
        }
        .brand-pill {
          border-radius: 999px;
          font-weight: 600;
          padding: 0.4rem 0.8rem;
        }
        .store-list-scroll {
          max-height: 70vh;
          overflow: auto;
        }
        .store-row {
          width: 100%;
          border: 0;
          background: var(--custom-white, #fff);
          border-bottom: 1px solid var(--default-border, #eef2f7);
          text-align: left;
          padding: 0.9rem 1rem;
          transition: background 0.15s ease;
        }
        .store-row:hover {
          background: rgba(var(--bs-primary-rgb), 0.06);
        }
        .store-row.active {
          background: rgba(var(--bs-primary-rgb), 0.12);
          box-shadow: inset 3px 0 0 var(--bs-primary);
        }
        .rate-schedule-section {
          border-top: 1px solid var(--default-border, #e5e7eb);
          border-bottom: 1px solid var(--default-border, #e5e7eb);
          padding: 1rem 0;
        }
        .rate-schedule-empty {
          padding: 0.75rem;
          border: 1px dashed var(--default-border, #d1d5db);
          border-radius: 6px;
          font-size: 0.82rem;
          text-align: center;
        }
        .rate-schedule-table {
          font-size: 0.82rem;
        }
        .rate-schedule-table th {
          color: var(--text-muted, #64748b);
          font-size: 0.7rem;
          font-weight: 600;
          text-transform: uppercase;
        }
        .tag-pill-container {
          display: flex;
          flex-wrap: wrap;
          gap: 6px;
          min-height: 28px;
          align-items: center;
        }
        .tag-pill {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          border-radius: 999px;
          padding: 3px 10px 3px 10px;
          font-size: 0.75rem;
          font-weight: 600;
          color: #fff;
          letter-spacing: 0.01em;
          white-space: nowrap;
        }
        .tag-pill-remove {
          background: none;
          border: none;
          color: rgba(255, 255, 255, 0.75);
          font-size: 1rem;
          line-height: 1;
          padding: 0;
          cursor: pointer;
          transition: color 0.1s;
        }
        .tag-pill-remove:hover {
          color: #fff;
        }
        .tag-suggestions {
          display: flex;
          flex-wrap: wrap;
          gap: 5px;
          align-items: center;
        }
        .tag-suggestion-chip {
          background: transparent;
          border: 1px solid;
          border-radius: 999px;
          padding: 2px 9px;
          font-size: 0.72rem;
          font-weight: 600;
          cursor: pointer;
          white-space: nowrap;
          transition:
            background 0.12s,
            color 0.12s;
          opacity: 0.8;
        }
        .tag-suggestion-chip:hover {
          opacity: 1;
        }
      `}</style>
    </Fragment>
  );
}
