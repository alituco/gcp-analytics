import type { Run } from "../api/types";

export function scrapeSummary(runs: Run[]) {
  const ordered = [...runs].sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt),
  );
  return {
    last: ordered.find((run) => !run.dryRun && run.status !== "queued"),
    queued: ordered
      .filter((run) => !run.dryRun && run.status === "queued")
      .sort((a, b) =>
        (a.notBefore || a.createdAt).localeCompare(b.notBefore || b.createdAt),
      )[0],
  };
}
