import { useEffect, useState } from "react";
import { Alert, Button, Card, Form } from "react-bootstrap";
import { accessFetch } from "@/src/lib/access/client";
import { withBase } from "@/src/lib/api/client";
import type { DailyReportBrand } from "./DailyReportsDashboard";

type ReportOptions = {
  stores: { storeIdNum: number; displayName: string }[];
  reportTypes: string[];
};
const REPORT_LABELS: Record<string, string> = {
  sales: "Daily Sales",
  traffic: "Daily Traffic",
  "wtd-summary": "Week-to-date Summary",
  "daily-comparison": "Daily Comparison",
};

export default function ReadOnlyDailyReports({
  brand,
}: {
  brand: Exclude<DailyReportBrand, "mooyah">;
}) {
  const [options, setOptions] = useState<ReportOptions | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [reportType, setReportType] = useState("sales");
  const [asOf, setAsOf] = useState(() => {
    const date = new Date();
    date.setDate(date.getDate() - 1);
    return date.toISOString().slice(0, 10);
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const prefix = brand === "rusty_taco" ? "rusty" : "dunn";
  useEffect(() => {
    let current = true;
    accessFetch(withBase(`/api/${prefix}/plum/report-options`), {
      credentials: "include",
    })
      .then(async (response) => {
        if (!response.ok)
          throw new Error(
            "Report options are unavailable. Try refreshing this page.",
          );
        return (await response.json()) as ReportOptions;
      })
      .then((value) => {
        if (current) {
          setOptions(value);
          setSelected(value.stores.map((store) => store.storeIdNum));
        }
      })
      .catch((reason) => {
        if (current && reason?.name !== "AbortError")
          setError(
            reason instanceof Error
              ? reason.message
              : "Unable to load report options.",
          );
      });
    return () => {
      current = false;
    };
  }, [prefix]);

  async function openReport(preview: boolean) {
    setError("");
    setBusy(true);
    const reportWindow = preview ? window.open("about:blank", "_blank") : null;
    if (reportWindow) reportWindow.opener = null;
    try {
      const path =
        reportType === "sales"
          ? brand === "rusty_taco"
            ? "daily-flash-pdf"
            : "daily-sales-pdf"
          : reportType === "traffic"
            ? "daily-traffic-pdf"
            : `${reportType}-pdf`;
      const response = await accessFetch(
        withBase(`/api/${prefix}/plum/${path}`),
        {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ asOf, storeIds: selected }),
        },
      );
      if (!response.ok)
        throw new Error(
          "The report could not be generated. Check your date and store selection, then try again.",
        );
      const url = URL.createObjectURL(await response.blob());
      if (preview && reportWindow) reportWindow.location.href = url;
      else {
        const link = document.createElement("a");
        link.href = url;
        link.download = `${prefix}_${reportType}_${asOf}.pdf`;
        link.click();
      }
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (reason) {
      reportWindow?.close();
      if (!(reason instanceof Error && reason.name === "AbortError"))
        setError(
          reason instanceof Error
            ? reason.message
            : "Unable to generate this report.",
        );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card className="custom-card">
      <Card.Body>
        <h1 className="fs-20">Daily Reports</h1>
        <p className="text-muted">
          Preview or download reports for your stores.
        </p>
        {error && (
          <Alert variant="danger" role="alert">
            {error}
          </Alert>
        )}
        {!options ? (
          <p>Loading report options…</p>
        ) : (
          <>
            <div className="d-flex flex-wrap gap-3 mb-4">
              <Form.Group controlId="report-kind">
                <Form.Label>Report</Form.Label>
                <Form.Select
                  value={reportType}
                  onChange={(event) => setReportType(event.target.value)}
                >
                  {options.reportTypes.map((type) => (
                    <option key={type} value={type}>
                      {REPORT_LABELS[type] ?? type}
                    </option>
                  ))}
                </Form.Select>
              </Form.Group>
              <Form.Group controlId="report-date">
                <Form.Label>As of date</Form.Label>
                <Form.Control
                  type="date"
                  value={asOf}
                  onChange={(event) => setAsOf(event.target.value)}
                />
              </Form.Group>
            </div>
            <fieldset className="mb-4">
              <legend className="fs-14">Stores</legend>
              <Form.Check
                id="report-all-stores"
                type="checkbox"
                label="All accessible stores"
                checked={
                  options.stores.length > 0 &&
                  selected.length === options.stores.length
                }
                onChange={(event) =>
                  setSelected(
                    event.target.checked
                      ? options.stores.map((store) => store.storeIdNum)
                      : [],
                  )
                }
              />
              {options.stores.map((store) => (
                <Form.Check
                  key={store.storeIdNum}
                  id={`report-store-${store.storeIdNum}`}
                  label={store.displayName}
                  checked={selected.includes(store.storeIdNum)}
                  onChange={(event) =>
                    setSelected((previous) =>
                      event.target.checked
                        ? [...previous, store.storeIdNum]
                        : previous.filter((id) => id !== store.storeIdNum),
                    )
                  }
                />
              ))}
            </fieldset>
            <div className="d-flex gap-2">
              <Button
                disabled={busy || !asOf || !selected.length}
                onClick={() => void openReport(true)}
              >
                Preview PDF
              </Button>
              <Button
                variant="outline-primary"
                disabled={busy || !asOf || !selected.length}
                onClick={() => void openReport(false)}
              >
                {busy ? "Preparing…" : "Download PDF"}
              </Button>
            </div>
          </>
        )}
      </Card.Body>
    </Card>
  );
}
