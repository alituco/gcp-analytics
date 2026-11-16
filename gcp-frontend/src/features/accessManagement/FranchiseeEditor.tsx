import React, { useState } from "react";
import { Alert, Button, Card, Col, Form, Row, Table } from "react-bootstrap";
import { CheckList, type ReviewChange } from "./Controls";
import { moduleName, type Franchisee, type Overview, type Team } from "./model";

export function FranchiseeSettings({
  team,
  franchisee,
  overview,
  review,
}: {
  team: Team;
  franchisee: Franchisee;
  overview: Overview;
  review: ReviewChange;
}) {
  const [approvals, setApprovals] = useState(
    team.modules
      .filter((module) => module.enabled)
      .map((module) => `${module.brand_key}:${module.module_id}`),
  );
  const options = overview.brands.flatMap((brand) =>
    Object.entries(overview.modules)
      .filter(
        ([, module]) =>
          module.franchiseeEligible &&
          Object.hasOwn(module.readiness, brand.brand_key),
      )
      .map(([id, module]) => ({
        value: `${brand.brand_key}:${id}`,
        label: `${brand.display_name} · ${moduleName(id)}${module.readiness[brand.brand_key] === "ready" ? "" : " (not available yet)"}`,
      })),
  );
  return (
    <>
      <Card className="custom-card">
        <Card.Header>
          <Card.Title>Stores for {franchisee.name}</Card.Title>
        </Card.Header>
        <Card.Body>
          <p className="text-muted">
            Current store assignments come from the existing franchisee records.
            Verified former ownership remains limited to its ownership dates.
          </p>
          <Table responsive size="sm" aria-label="Franchisee store roster">
            <thead>
              <tr>
                <th>Store</th>
                <th>Brand</th>
                <th>Access</th>
              </tr>
            </thead>
            <tbody>
              {team.stores.map((store) => (
                <tr key={store.id}>
                  <td>
                    {store.display_name} · {store.store_key}
                    {store.is_active ? "" : " · inactive"}
                  </td>
                  <td>
                    {overview.brands.find(
                      (brand) => brand.brand_key === store.brand_key,
                    )?.display_name ?? store.brand_key}
                  </td>
                  <td>
                    {Number(store.owner_franchisee_id) === franchisee.id
                      ? "Currently assigned"
                      : "Ownership dates apply"}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
          {!team.stores.length && (
            <p>No confirmed stores are available for this franchisee.</p>
          )}
        </Card.Body>
      </Card>
      {franchisee.grantable && team.organization.is_active && (
        <Card className="custom-card">
          <Card.Header>
            <Card.Title>Approved franchisee modules</Card.Title>
          </Card.Header>
          <Card.Body>
            <CheckList
              label="Brand and module approvals"
              options={options}
              values={approvals}
              onChange={setApprovals}
            />
            <p className="small text-muted">
              Viewers still need their own module selection or all-approved
              access. Approval does not publish an unavailable module.
            </p>
            <Button
              onClick={() =>
                review({
                  title: "Review module approvals",
                  summary: [
                    franchisee.name,
                    ...(approvals.length
                      ? approvals.map(
                          (key) =>
                            options.find((option) => option.value === key)
                              ?.label ?? key,
                        )
                      : ["No modules approved"]),
                    "Unselected modules will no longer be approved for this franchisee.",
                  ],
                  path: `/admin/franchisees/${franchisee.id}/modules`,
                  method: "PUT",
                  body: {
                    expectedRevision: Number(team.organization.revision),
                    approvals: approvals.map((key) => {
                      const [brandKey, moduleId] = key.split(":");
                      return { brandKey, moduleId, enabled: true };
                    }),
                  },
                })
              }
            >
              Review approvals
            </Button>
          </Card.Body>
        </Card>
      )}
      {team.organization.id && (
        <Card className="custom-card">
          <Card.Body>
            <details>
              <summary>Franchisee access status</summary>
              <p className="mt-3">
                {team.organization.is_active
                  ? "Reporting and team access is active. Suspending access preserves its settings and removes access through this franchisee."
                  : "Reporting and team access is suspended. Restoring access uses the existing settings."}
              </p>
              <Button
                variant={
                  team.organization.is_active
                    ? "outline-danger"
                    : "outline-primary"
                }
                disabled={!franchisee.isActive}
                onClick={() =>
                  review({
                    title: team.organization.is_active
                      ? "Suspend franchisee access"
                      : "Restore franchisee access",
                    summary: [
                      franchisee.name,
                      team.organization.is_active
                        ? "Suspend access across this franchisee's memberships. Other franchisee and staff grants remain unchanged."
                        : "Restore this franchisee's existing memberships and report settings.",
                    ],
                    path: `/admin/organizations/${team.organization.id}`,
                    method: "PATCH",
                    body: {
                      name: franchisee.name,
                      isActive: !team.organization.is_active,
                      expectedRevision: Number(team.organization.revision),
                    },
                  })
                }
              >
                {team.organization.is_active
                  ? "Suspend franchisee access"
                  : "Restore franchisee access"}
              </Button>
            </details>
          </Card.Body>
        </Card>
      )}
    </>
  );
}

export function StoreTransfers({
  overview,
  review,
}: {
  overview: Overview;
  review: ReviewChange;
}) {
  const [storeId, setStoreId] = useState("");
  const [franchiseeId, setFranchiseeId] = useState("");
  const [mode, setMode] = useState<"transfer" | "history">("transfer");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [evidence, setEvidence] = useState("");
  const store = overview.stores.find(
    (candidate) => String(candidate.id) === storeId,
  );
  const franchisee = overview.franchisees.find(
    (candidate) => String(candidate.id) === franchiseeId,
  );
  const currentFranchisee = overview.franchisees.find(
    (candidate) => candidate.id === Number(store?.owner_franchisee_id),
  );
  const ready = Boolean(
    store &&
    franchisee?.isActive &&
    franchisee.unavailableReason !== "access_suspended" &&
    evidence.trim() &&
    startDate &&
    (mode === "history"
      ? endDate && startDate < endDate
      : currentFranchisee && franchisee.id !== currentFranchisee.id),
  );
  const requestChange = () => {
    if (!ready || !store || !franchisee) return;
    const body = {
      franchiseeId: franchisee.id,
      expectedRevision: Number(store.ownership_revision ?? 0),
      evidence,
    };
    review(
      mode === "history"
        ? {
            title: "Review verified ownership history",
            summary: [
              `${store.display_name} · ${store.store_key}`,
              franchisee.name,
              `Owned from ${startDate} up to, but not including, ${endDate}.`,
              `Evidence: ${evidence}`,
              "Only this verified date range becomes available to the former owner.",
            ],
            path: `/admin/stores/${storeId}/ownership-periods`,
            method: "POST",
            body: { ...body, startDate, endDateExclusive: endDate },
          }
        : {
            title: "Review store transfer",
            summary: [
              `${store.display_name} · ${store.store_key}`,
              `Current franchisee: ${currentFranchisee?.name}`,
              `New franchisee: ${franchisee.name}`,
              `Effective business date: ${startDate}`,
              "The new owner receives all analytics history. The former owner retains only its verified ownership dates.",
              `Evidence: ${evidence}`,
            ],
            path: `/admin/stores/${storeId}/transfer`,
            method: "POST",
            body: { ...body, effectiveDate: startDate },
          },
    );
  };
  return (
    <Card className="custom-card">
      <Card.Header>
        <Card.Title>Store transfers and verified history</Card.Title>
      </Card.Header>
      <Card.Body>
        <p className="text-muted">
          Use this only for an actual ownership change or verified historical
          correction. Routine access already follows the franchisee&apos;s
          assigned stores.
        </p>
        <Row>
          <Col lg={6}>
            <Form.Label htmlFor="transfer-store">Store</Form.Label>
            <Form.Select
              id="transfer-store"
              className="mb-3"
              value={storeId}
              onChange={(event) => {
                setStoreId(event.target.value);
                setFranchiseeId("");
                setStartDate("");
                setEndDate("");
                setEvidence("");
              }}
            >
              <option value="">Choose a store</option>
              {overview.stores.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.display_name} · {candidate.store_key} ·{" "}
                  {overview.brands.find(
                    (brand) => brand.brand_key === candidate.brand_key,
                  )?.display_name ?? candidate.brand_key}
                </option>
              ))}
            </Form.Select>
            {store && (
              <p>
                Current franchisee:{" "}
                <strong>{currentFranchisee?.name ?? "Not confirmed"}</strong>
              </p>
            )}
            <Form.Label htmlFor="transfer-change">Change</Form.Label>
            <Form.Select
              id="transfer-change"
              className="mb-3"
              value={mode}
              onChange={(event) => {
                setMode(event.target.value as "transfer" | "history");
                setFranchiseeId("");
              }}
            >
              <option value="transfer">Transfer to another franchisee</option>
              <option value="history">Add verified former ownership</option>
            </Form.Select>
            {store && mode === "transfer" && !currentFranchisee && (
              <Alert variant="warning">
                A confirmed current franchisee is required before recording a
                transfer.
              </Alert>
            )}
            <Form.Label htmlFor="transfer-franchisee">
              {mode === "transfer" ? "New franchisee" : "Former franchisee"}
            </Form.Label>
            <Form.Select
              id="transfer-franchisee"
              className="mb-3"
              value={franchiseeId}
              onChange={(event) => setFranchiseeId(event.target.value)}
            >
              <option value="">Choose a franchisee</option>
              {overview.franchisees
                .filter(
                  (candidate) =>
                    candidate.isActive &&
                    candidate.unavailableReason !== "access_suspended" &&
                    (mode === "history" ||
                      candidate.id !== currentFranchisee?.id),
                )
                .map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    {candidate.name}
                  </option>
                ))}
            </Form.Select>
            <Form.Label htmlFor="transfer-start">
              {mode === "transfer"
                ? "Transfer business date"
                : "First owned business date"}
            </Form.Label>
            <Form.Control
              id="transfer-start"
              className="mb-3"
              type="date"
              value={startDate}
              onChange={(event) => setStartDate(event.target.value)}
            />
            {mode === "history" && (
              <>
                <Form.Label htmlFor="transfer-end">
                  First business date no longer owned
                </Form.Label>
                <Form.Control
                  id="transfer-end"
                  className="mb-3"
                  type="date"
                  value={endDate}
                  onChange={(event) => setEndDate(event.target.value)}
                />
              </>
            )}
            <Form.Label htmlFor="transfer-evidence">
              Ownership evidence
            </Form.Label>
            <Form.Control
              id="transfer-evidence"
              className="mb-3"
              as="textarea"
              rows={2}
              maxLength={1000}
              placeholder="Reference to the verified transfer or ownership record"
              value={evidence}
              onChange={(event) => setEvidence(event.target.value)}
            />
            <Button disabled={!ready} onClick={requestChange}>
              Review ownership change
            </Button>
          </Col>
          <Col lg={6}>
            <Alert variant="info">
              Unknown ownership dates do not grant former-owner access. Date
              ranges end just before their final date.
            </Alert>
            {store && (
              <Table responsive size="sm">
                <thead>
                  <tr>
                    <th>Franchisee</th>
                    <th>From</th>
                    <th>Until</th>
                  </tr>
                </thead>
                <tbody>
                  {store.ownership_periods?.map((period, index) => (
                    <tr key={`${period.organization_id}-${index}`}>
                      <td>
                        {overview.organizations.find(
                          (candidate) =>
                            candidate.id === period.organization_id,
                        )?.name ?? "Franchisee"}
                      </td>
                      <td>
                        {period.start_business_date?.slice(0, 10) ??
                          "Unverified"}
                      </td>
                      <td>
                        {period.is_current
                          ? "Current owner"
                          : period.end_business_date?.slice(0, 10)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Col>
        </Row>
      </Card.Body>
    </Card>
  );
}
