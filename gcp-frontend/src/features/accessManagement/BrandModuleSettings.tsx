import React, { useState } from "react";
import { Button, Card, Form, Table } from "react-bootstrap";
import { type ReviewChange } from "./Controls";
import { moduleName, type Overview } from "./model";

/** One release setting per brand, independent of who owns its stores. */
export function BrandModuleSettings({
  overview,
  review,
}: {
  overview: Overview;
  review: ReviewChange;
}) {
  const [enabled, setEnabled] = useState(
    () =>
      new Set(
        overview.brandModules.approvals
          .filter((value) => value.enabled)
          .map((value) => `${value.brand_key}:${value.module_id}`),
      ),
  );
  const modules = Object.entries(overview.modules).filter(
    ([, module]) => module.franchiseeEligible,
  );
  const choices = overview.brands.flatMap((brand) =>
    modules
      .filter(([, module]) => module.readiness[brand.brand_key] === "ready")
      .map(([moduleId]) => ({
        brandKey: brand.brand_key,
        moduleId,
        enabled: enabled.has(`${brand.brand_key}:${moduleId}`),
      })),
  );
  const saved = new Set(
    overview.brandModules.approvals
      .filter((value) => value.enabled)
      .map((value) => `${value.brand_key}:${value.module_id}`),
  );
  const changes = choices.filter(
    (choice) =>
      choice.enabled !== saved.has(`${choice.brandKey}:${choice.moduleId}`),
  );
  return (
    <Card className="custom-card">
      <Card.Header>
        <Card.Title>Reports available to franchisees</Card.Title>
      </Card.Header>
      <Card.Body>
        <p className="text-muted">
          Enable a report once for every franchisee and current or future store
          of that brand. People still see only their assigned stores and
          reports.
        </p>
        <Table
          responsive
          className="align-middle"
          aria-label="Brand module availability"
        >
          <thead>
            <tr>
              <th>Report</th>
              {overview.brands.map((brand) => (
                <th key={brand.brand_key}>{brand.display_name}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {modules.map(([moduleId, module]) => (
              <tr key={moduleId}>
                <th scope="row" className="fw-normal">
                  {moduleName(moduleId)}
                </th>
                {overview.brands.map((brand) => {
                  const key = `${brand.brand_key}:${moduleId}`;
                  const available =
                    module.readiness[brand.brand_key] === "ready";
                  return (
                    <td key={brand.brand_key}>
                      {available ? (
                        <Form.Check
                          type="switch"
                          id={`brand-module-${key}`}
                          aria-label={`${brand.display_name} · ${moduleName(moduleId)}`}
                          checked={enabled.has(key)}
                          onChange={(event) => {
                            const next = new Set(enabled);
                            if (event.target.checked) next.add(key);
                            else next.delete(key);
                            setEnabled(next);
                          }}
                        />
                      ) : (
                        <span className="text-muted small">Not available</span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </Table>
        <Button
          disabled={!changes.length}
          onClick={() =>
            review({
              title: "Review brand modules",
              summary: [
                ...changes.map(
                  (choice) =>
                    `${overview.brands.find((brand) => brand.brand_key === choice.brandKey)?.display_name ?? choice.brandKey} · ${moduleName(choice.moduleId)}: ${choice.enabled ? "Enabled" : "Disabled"}`,
                ),
                "Applies to every franchisee of these brands. Individual store and report limits still apply.",
              ],
              path: "/admin/brand-modules",
              method: "PUT",
              body: {
                expectedRevision: overview.brandModules.revision,
                approvals: choices,
              },
            })
          }
        >
          Save modules
        </Button>
      </Card.Body>
    </Card>
  );
}
