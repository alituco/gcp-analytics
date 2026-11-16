import React, { useState } from "react";
import { Alert, Button, Card, Col, Form, Row, Table } from "react-bootstrap";
import { CheckList, type ReviewChange } from "./Controls";
import { moduleName, type Overview, type Team } from "./model";

export function NewBusinessEditor({ review }: { review: ReviewChange }) {
  const [name, setName] = useState("");
  return (
    <Card className="custom-card">
      <Card.Header>
        <Card.Title>Create a business</Card.Title>
      </Card.Header>
      <Card.Body>
        <Form
          onSubmit={(event) => {
            event.preventDefault();
            review({
              title: "Review new business",
              summary: [
                name,
                "No stores, owners or reporting modules are assigned automatically.",
              ],
              path: "/admin/organizations",
              method: "POST",
              body: { name },
            });
          }}
        >
          <Form.Label htmlFor="business-name">Business name</Form.Label>
          <Form.Control
            id="business-name"
            className="mb-3"
            maxLength={200}
            required
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <Button type="submit" disabled={!name.trim()}>
            Review business
          </Button>
        </Form>
      </Card.Body>
    </Card>
  );
}
export function BusinessSettings({
  team,
  overview,
  review,
}: {
  team: Team;
  overview: Overview;
  review: ReviewChange;
}) {
  const [name, setName] = useState(team.organization.name);
  const [active, setActive] = useState(team.organization.is_active);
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
    <Row>
      <Col lg={5}>
        <Card className="custom-card">
          <Card.Header>
            <Card.Title>Business settings</Card.Title>
          </Card.Header>
          <Card.Body>
            <Form.Label>Name</Form.Label>
            <Form.Control
              className="mb-3"
              maxLength={200}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
            <Form.Check
              className="mb-3"
              id="business-active"
              label="Business access active"
              checked={active}
              onChange={(event) => setActive(event.target.checked)}
            />
            <Button
              disabled={!name.trim()}
              onClick={() =>
                review({
                  title: "Review business settings",
                  summary: [
                    name,
                    active
                      ? "Business access active"
                      : "Suspend this business's access across all memberships.",
                  ],
                  path: `/admin/organizations/${team.organization.id}`,
                  method: "PATCH",
                  body: {
                    name,
                    isActive: active,
                    expectedRevision: Number(team.organization.revision),
                  },
                })
              }
            >
              Review settings
            </Button>
          </Card.Body>
        </Card>
      </Col>
      <Col lg={7}>
        <Card className="custom-card">
          <Card.Header>
            <Card.Title>Approved business modules</Card.Title>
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
                    team.organization.name,
                    ...(approvals.length
                      ? approvals.map(
                          (key) =>
                            options.find((option) => option.value === key)
                              ?.label ?? key,
                        )
                      : ["No modules approved"]),
                    "Unselected modules will no longer be approved for this business.",
                  ],
                  path: `/admin/organizations/${team.organization.id}/modules`,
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
      </Col>
    </Row>
  );
}
export function OwnershipEditor({
  overview,
  review,
}: {
  overview: Overview;
  review: ReviewChange;
}) {
  const [storeId, setStoreId] = useState("");
  const [organizationId, setOrganizationId] = useState("");
  const [mode, setMode] = useState<"current" | "history">("current");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [unknownStart, setUnknownStart] = useState(false);
  const [evidence, setEvidence] = useState("");
  const store = overview.stores.find(
    (candidate) => String(candidate.id) === storeId,
  );
  const current = store?.ownership_periods?.find((period) => period.is_current);
  const organization = overview.organizations.find(
    (candidate) => candidate.id === organizationId,
  );
  const ready = Boolean(
    store &&
    organization &&
    evidence.trim() &&
    (mode === "history"
      ? startDate && endDate && startDate < endDate
      : current
        ? startDate
        : unknownStart || startDate),
  );
  const requestChange = () => {
    if (!store || !organization) return;
    const body = {
      organizationId,
      expectedRevision: Number(store.ownership_revision ?? 0),
      evidence,
    };
    const label = `${store.display_name} · ${store.store_key}`;
    if (mode === "history")
      review({
        title: "Review verified ownership history",
        summary: [
          label,
          organization.name,
          `Owned from ${startDate} up to, but not including, ${endDate}.`,
          `Evidence: ${evidence}`,
          "Only this verified date range becomes available to the former owner.",
        ],
        path: `/admin/stores/${storeId}/ownership-periods`,
        method: "POST",
        body: { ...body, startDate, endDateExclusive: endDate },
      });
    else if (current)
      review({
        title: "Review store transfer",
        summary: [
          label,
          `New owner: ${organization.name}`,
          `Effective business date: ${startDate}`,
          "The new owner receives all analytics history. The former owner retains only its verified ownership dates.",
          `Evidence: ${evidence}`,
        ],
        path: `/admin/stores/${storeId}/transfer`,
        method: "POST",
        body: { ...body, effectiveDate: startDate },
      });
    else
      review({
        title: "Review current owner",
        summary: [
          label,
          organization.name,
          unknownStart
            ? "Acquisition date is unknown; it will not become an unlimited former-owner period."
            : `Acquisition business date: ${startDate}`,
          "The confirmed current owner receives all analytics history.",
          `Evidence: ${evidence}`,
        ],
        path: `/admin/stores/${storeId}/ownership`,
        method: "PUT",
        body: { ...body, startDate: unknownStart ? null : startDate },
      });
  };
  return (
    <Card className="custom-card">
      <Card.Header>
        <Card.Title>Store ownership and history</Card.Title>
      </Card.Header>
      <Card.Body>
        <Row>
          <Col lg={6}>
            <Form.Label>Store</Form.Label>
            <Form.Select
              className="mb-3"
              value={storeId}
              onChange={(event) => {
                setStoreId(event.target.value);
                setOrganizationId("");
                setStartDate("");
                setEndDate("");
                setUnknownStart(false);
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
            <Form.Label>Change</Form.Label>
            <Form.Select
              className="mb-3"
              value={mode}
              onChange={(event) =>
                setMode(event.target.value as "current" | "history")
              }
            >
              <option value="current">
                {current ? "Transfer to a new owner" : "Confirm current owner"}
              </option>
              <option value="history">Add verified former ownership</option>
            </Form.Select>
            <Form.Label>Business</Form.Label>
            <Form.Select
              className="mb-3"
              value={organizationId}
              onChange={(event) => setOrganizationId(event.target.value)}
            >
              <option value="">Choose a business</option>
              {overview.organizations
                .filter(
                  (candidate) =>
                    candidate.is_active &&
                    (mode === "history" ||
                      candidate.id !== current?.organization_id),
                )
                .map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    {candidate.name}
                  </option>
                ))}
            </Form.Select>
            {mode === "current" && !current && (
              <Form.Check
                className="mb-3"
                id="unknown-acquisition"
                label="Acquisition date is not yet verified"
                checked={unknownStart}
                onChange={(event) => setUnknownStart(event.target.checked)}
              />
            )}
            {!(mode === "current" && !current && unknownStart) && (
              <>
                <Form.Label>
                  {mode === "current" && current
                    ? "Transfer business date"
                    : "First owned business date"}
                </Form.Label>
                <Form.Control
                  className="mb-3"
                  type="date"
                  value={startDate}
                  onChange={(event) => setStartDate(event.target.value)}
                />
              </>
            )}
            {mode === "history" && (
              <>
                <Form.Label>First business date no longer owned</Form.Label>
                <Form.Control
                  className="mb-3"
                  type="date"
                  value={endDate}
                  onChange={(event) => setEndDate(event.target.value)}
                />
              </>
            )}
            <Form.Label>Ownership evidence</Form.Label>
            <Form.Control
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
            <Alert variant="light">
              Use verified business dates. Do not infer acquisition dates from
              account creation or store imports. Sales history access does not
              grant another business&apos;s invoice or payment records.
            </Alert>
            {store && (
              <Table responsive size="sm">
                <thead>
                  <tr>
                    <th>Business</th>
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
                        )?.name ?? "Business"}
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
