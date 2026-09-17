import type { EzcaterDashboardState } from "../hooks/useEzcaterDashboard";
import { timestamp } from "../utils/formatters";

type Props = Pick<EzcaterDashboardState, "dashboard">;

export function SourceUploadsPanel({ dashboard }: Props) {
  return (
    <section
      className="mt-6 rounded-xl border border-gray-700 p-6"
      aria-labelledby="source-storage-heading"
    >
      <h2 id="source-storage-heading" className="text-lg font-semibold">
        Source files in S3
      </h2>
      <p className="mt-2 text-sm text-gray-400">
        Preserve the original workbook, payment, workbook data, order details,
        reconciliation, and manifest for each snapshot. Uploads also retain
        incomplete evidence; only verified financial records are imported.
      </p>
      {!dashboard?.sourceSnapshots ? (
        <p className="mt-3 text-sm text-gray-400">Waiting for dashboard…</p>
      ) : (
        <>
          <p className="mt-3 text-sm">
            Uploads {dashboard.sourceSnapshots.enabled ? "enabled" : "disabled"}
            {" · "}Last upload{" "}
            {timestamp(dashboard.sourceSnapshots.lastUploadedAt)}
          </p>
          <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
            {(
              [
                ["Uploaded", dashboard.sourceSnapshots.uploaded],
                ["Pending", dashboard.sourceSnapshots.pending],
                ["Uploading", dashboard.sourceSnapshots.uploading],
                ["Failed", dashboard.sourceSnapshots.failed],
              ] as const
            ).map(([label, count]) => (
              <div key={label}>
                <dt className="text-xs text-gray-400">{label}</dt>
                <dd className="mt-1 text-lg font-semibold">{count}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-3 text-xs text-gray-400">
            Counts include historical snapshots. A successful upload confirms
            file storage; reconciliation is checked separately before import.
            Dry runs keep their evidence locally and do not upload to S3.
          </p>
          {dashboard.sourceSnapshots.failed > 0 && (
            <p className="mt-3 text-sm text-amber-300">
              Some source files could not be uploaded. Check the affected run
              and resolve its reported issue before resuming.
            </p>
          )}
        </>
      )}
    </section>
  );
}
