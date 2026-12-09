import { useState } from "react";
import { Badge, Button, Card, Table } from "react-bootstrap";

import ItemMappingReviewDialog from "./ItemMappingReviewDialog";
import type { DunnItemMappingRun, PlumIngestionRun } from "../api/types";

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
  const byRun = new Map(mappings.map((m) => [m.runId, m]));
  // The existing sales endpoint can serialize PostgreSQL bigint IDs as strings.
  const salesById = new Map(runs.map((r) => [Number(r.id), r]));
  const runIds = [...new Set([...salesById.keys(), ...byRun.keys()])];
  const pending = review
    ? (byRun.get(review.runId)?.items ?? []).filter(
        (i) => i.status !== "mapped",
      )
    : [];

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
                const first =
                  complete &&
                  (mapping.items.find((i) => i.status === "review") ??
                    mapping.items.find((i) => i.status === "waiting"));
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
                          onClick={() => setReview({ runId, code: first.code })}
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
      {review && (
        <ItemMappingReviewDialog
          key={`${review.runId}:${review.code}`}
          runId={review.runId}
          code={review.code}
          items={pending}
          changeCode={(code) => setReview({ runId: review.runId, code })}
          close={() => setReview(null)}
          onSaved={() => {
            setReview(null);
            void reload();
          }}
        />
      )}
    </>
  );
}
