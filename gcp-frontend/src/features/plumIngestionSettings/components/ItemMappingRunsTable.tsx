import { useState } from "react";
import {
  Alert,
  Badge,
  Button,
  Card,
  Form,
  Modal,
  Table,
} from "react-bootstrap";

import { reviewDunnItemMapping } from "../api/plumIngestionSettingsApi";
import type {
  DunnItemMappingRun,
  DunnMappingCandidate,
  PlumIngestionRun,
} from "../api/types";

function status(
  run: PlumIngestionRun | undefined,
  mapping?: DunnItemMappingRun,
) {
  if (!mapping) {
    if (run?.triggerType === "dry_run") return ["secondary", "Dry run"];
    return run?.status === "pending" || run?.status === "running"
      ? ["secondary", "Pending"]
      : ["secondary", "Not checked"];
  }
  if (mapping.status === "failed") return ["danger", "Failed"];
  if (mapping.status === "running") return ["info", "Running"];
  if (mapping.reviewCount) return ["warning", "Needs review"];
  if (mapping.waitingCount) return ["secondary", "Waiting for a match"];
  return ["success", "Complete"];
}

export default function ItemMappingRunsTable({
  runs,
  mappings,
  reload,
  loading,
}: {
  runs: PlumIngestionRun[];
  mappings: DunnItemMappingRun[];
  reload: () => Promise<unknown>;
  loading: boolean;
}) {
  const [review, setReview] = useState<{ runId: number; code: string } | null>(
    null,
  );
  const [choice, setChoice] = useState<DunnMappingCandidate | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const byRun = new Map(mappings.map((m) => [m.runId, m]));
  // The existing sales endpoint can serialize PostgreSQL bigint IDs as strings.
  const salesById = new Map(runs.map((r) => [Number(r.id), r]));
  const runIds = [...new Set([...salesById.keys(), ...byRun.keys()])];
  const pending = review
    ? (byRun
        .get(review.runId)
        ?.items.filter((item) => item.status === "review") ?? [])
    : [];
  const item = pending.find((p) => p.code === review?.code);
  const validChoice = item?.candidates.find(
    (c) => c.itemId === choice?.itemId && c.buttonName === choice.buttonName,
  );

  function open(runId: number, code: string) {
    setReview({ runId, code });
    setChoice(null);
    setError("");
  }

  async function save() {
    if (!review || !validChoice || saving) return;
    setSaving(true);
    setError("");
    try {
      await reviewDunnItemMapping(review.runId, review.code, validChoice);
      setReview(null);
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the mapping.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <Card className="custom-card mt-3">
        <Card.Header>
          <Card.Title className="mb-0">Item Mapping Runs</Card.Title>
        </Card.Header>
        <Card.Body>
          <Table
            responsive
            bordered
            hover
            size="sm"
            className="mb-0 align-middle"
          >
            <thead>
              <tr>
                <th>Run ID</th>
                <th>Target Date</th>
                <th>Status</th>
                <th>Items Mapped</th>
                <th>Needs Review</th>
                <th>Waiting for Match</th>
                <th>
                  <span className="visually-hidden">Action</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {!runIds.length && (
                <tr>
                  <td colSpan={7} className="text-center text-muted">
                    {loading ? "Loading runs…" : "No runs yet."}
                  </td>
                </tr>
              )}
              {runIds.map((runId) => {
                const run = salesById.get(runId);
                const mapping = byRun.get(runId);
                const [variant, label] = status(run, mapping);
                const complete = mapping?.status === "complete";
                const first = mapping?.items.find((i) => i.status === "review");
                return (
                  <tr key={runId}>
                    <td>{runId}</td>
                    <td>{run?.targetBusiDate ?? mapping?.businessDate}</td>
                    <td>
                      <Badge
                        bg={variant}
                        text={variant === "warning" ? "dark" : undefined}
                      >
                        {label}
                      </Badge>
                      {mapping?.error && (
                        <div className="small text-danger">{mapping.error}</div>
                      )}
                    </td>
                    <td>{complete ? mapping.mappedCount : "—"}</td>
                    <td>{complete ? mapping.reviewCount : "—"}</td>
                    <td>{complete ? mapping.waitingCount : "—"}</td>
                    <td>
                      {first && (
                        <Button
                          size="sm"
                          variant="outline-secondary"
                          onClick={() => open(runId, first.code)}
                        >
                          Review
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </Card.Body>
      </Card>
      <Modal
        show={!!review}
        onHide={() => {
          if (!saving) setReview(null);
        }}
        centered
        aria-labelledby="item-mapping-title"
      >
        <Modal.Header closeButton={!saving}>
          <Modal.Title id="item-mapping-title">Review item mapping</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {error && (
            <Alert variant="danger" role="alert">
              {error}
            </Alert>
          )}
          {review && pending.length > 1 && (
            <Form.Group controlId="review-product" className="mb-3">
              <Form.Label>xFormity product</Form.Label>
              <Form.Select
                value={review.code}
                disabled={saving}
                onChange={(e) => open(review.runId, e.target.value)}
              >
                {pending.map((p) => (
                  <option key={p.code} value={p.code}>
                    {p.code} · {p.name}
                  </option>
                ))}
              </Form.Select>
            </Form.Group>
          )}
          {item ? (
            <>
              {pending.length <= 1 && (
                <p>
                  <strong>{item.name}</strong>
                  <br />
                  <span className="text-muted">xFormity code {item.code}</span>
                </p>
              )}
              <fieldset disabled={saving}>
                <legend className="fs-6">Choose the matching Plum item</legend>
                {item.candidates.map((c, index) => (
                  <Form.Check
                    key={JSON.stringify([c.itemId, c.buttonName])}
                    id={`mapping-candidate-${index}`}
                    type="radio"
                    name="mapping-candidate"
                    label={`${c.itemId} · ${c.buttonName}`}
                    checked={c === validChoice}
                    onChange={() => setChoice(c)}
                  />
                ))}
              </fieldset>
            </>
          ) : (
            <p className="mb-0">This item is no longer awaiting review.</p>
          )}
        </Modal.Body>
        <Modal.Footer>
          <Button
            variant="outline-secondary"
            disabled={saving}
            onClick={() => setReview(null)}
          >
            Cancel
          </Button>
          <Button disabled={!validChoice || saving} onClick={() => void save()}>
            {saving ? "Saving…" : "Save"}
          </Button>
        </Modal.Footer>
      </Modal>
    </>
  );
}
