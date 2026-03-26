import React, { Fragment } from "react";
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
} from "react-bootstrap";

import Seo from "@/shared/layouts-components/seo/seo";
import { getBrandName } from "@/src/lib/auth/brandSelection";

import Box from "./Box";
import {
  hasProfileData,
  type StoreProfileDraft,
  useStoreProfiles,
} from "../hooks/useStoreProfiles";

export default function StoreProfilesDashboard() {
  const {
    brands,
    selectedBrandKey,
    loadingBrands,
    brandError,
    profiles,
    loadingProfiles,
    profilesError,
    canEdit,
    query,
    selectedStoreId,
    draft,
    saving,
    saveMessage,
    saveError,
    filteredProfiles,
    selectedProfile,
    dirty,
    headerBrandLabel,
    estateOptions,
    serviceOptions,
    setQuery,
    setSelectedStoreId,
    setDraft,
    selectBrand,
    onSave,
    onReset,
  } = useStoreProfiles();

  return (
    <Fragment>
      <Seo title="Store Profiles" />

      <Box className="store-profiles-shell">
        <Box className="hero-panel mb-4">
          <Box>
            <h1 className="hero-title mb-1">Store Profile Studio</h1>
            <p className="hero-subtitle mb-0">
              Edit site details, seating, and service format across your stores.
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
                    disabled={!canEdit || !selectedProfile || !dirty || saving}
                    onClick={onReset}
                  >
                    Reset
                  </Button>
                  <Button
                    variant="primary"
                    disabled={!canEdit || !selectedProfile || !dirty || saving}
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
                        Read-only mode: only GCP users can edit store profiles.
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
      `}</style>
    </Fragment>
  );
}
