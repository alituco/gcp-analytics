import React from "react";
import { Badge, Button, Card, Spinner, Table } from "react-bootstrap";

export type ReportSendRun = {
  id: number;
  triggerType: string;
  asOfDate: string;
  status: string;
  requestedByEmail: string | null;
  createdAt: string;
  finishedAt: string | null;
  errorText: string | null;
};

type RecentReportSendsProps = {
  runs: ReportSendRun[];
  loading?: boolean;
  onRefresh: () => void | Promise<void>;
};

function timestamp(value: string | null): string {
  if (!value) return "-";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}

function statusVariant(status: string) {
  if (status === "succeeded") return "success";
  if (status === "failed") return "danger";
  if (status === "running" || status === "queued") return "warning";
  return "secondary";
}

export default function RecentReportSends({
  runs,
  loading = false,
  onRefresh,
}: RecentReportSendsProps) {
  return (
    <Card className="custom-card mt-3">
      <Card.Header className="d-flex align-items-center justify-content-between">
        <Card.Title className="mb-0">Recent Sends</Card.Title>
        <Button
          size="sm"
          variant="outline-secondary"
          onClick={() => void onRefresh()}
          disabled={loading}
          title="Refresh sends"
          aria-label="Refresh recent sends"
        >
          {loading ? (
            <Spinner animation="border" size="sm" />
          ) : (
            <i className="ri-refresh-line" />
          )}
        </Button>
      </Card.Header>
      <Card.Body className="p-0">
        <div className="table-responsive">
          <Table hover className="mb-0 align-middle">
            <thead>
              <tr>
                <th>Run</th>
                <th>Trigger</th>
                <th>Report date</th>
                <th>Status</th>
                <th>Requested by</th>
                <th>Created</th>
                <th>Finished</th>
                <th>Error</th>
              </tr>
            </thead>
            <tbody>
              {runs.length === 0 ? (
                <tr>
                  <td colSpan={8} className="text-center text-muted py-4">
                    {loading ? "Loading sends..." : "No sends yet."}
                  </td>
                </tr>
              ) : (
                runs.map((run) => (
                  <tr key={run.id}>
                    <td>{run.id}</td>
                    <td className="text-capitalize">{run.triggerType}</td>
                    <td>{run.asOfDate}</td>
                    <td>
                      <Badge bg={statusVariant(run.status)}>{run.status}</Badge>
                    </td>
                    <td>{run.requestedByEmail ?? "-"}</td>
                    <td>{timestamp(run.createdAt)}</td>
                    <td>{timestamp(run.finishedAt)}</td>
                    <td
                      className={run.errorText ? "text-danger" : "text-muted"}
                      style={{ maxWidth: 280 }}
                      title={run.errorText ?? undefined}
                    >
                      {run.errorText ? run.errorText.slice(0, 140) : "-"}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </Table>
        </div>
      </Card.Body>
    </Card>
  );
}
