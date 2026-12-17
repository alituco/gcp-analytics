import { accessFetch } from "@/src/lib/access/client";
import { useState } from "react";

import Seo from "@/shared/layouts-components/seo/seo";
import { withBase } from "@/src/lib/api/client";
import { notifyPricingChange } from "../recipeCatalog/pricingRevision";
import { ImportPreview, type ImportResult } from "./ImportPreview";
import ItradeReviews from "./ItradeReviews";
import { WeeklyCoverage } from "./WeeklyCoverage";
import styles from "./ItradeImports.module.css";

const formatter = new Intl.NumberFormat("en-US");
const maxFileBytes = 128 * 1024 * 1024;

export function ItradeImports() {
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState<"preview" | "import" | null>(null);
  const [error, setError] = useState("");
  const [coverageVersion, setCoverageVersion] = useState(0);

  function chooseFile(nextFile: File | null) {
    setResult(null);
    setError("");
    setFile(nextFile);
    if (!nextFile) return;
    if (
      !/\.csv$/i.test(nextFile.name) ||
      nextFile.size === 0 ||
      nextFile.size > maxFileBytes
    ) {
      setFile(null);
      setError("Choose a nonempty CSV file of 128 MiB or less.");
    }
  }

  async function upload(action: "preview" | "import") {
    if (!file || busy) return;
    const query = new URLSearchParams({ filename: file.name });
    if (action === "import") {
      if (!result?.canImport || result.status !== "preview") return;
      query.set("sha256", result.sha256);
    }
    setBusy(action);
    setError("");
    try {
      const response = await accessFetch(
        withBase("/api/admin/itrade/" + action + "?" + query),
        {
          method: "POST",
          headers: { "Content-Type": "application/octet-stream" },
          credentials: "include",
          body: file,
        },
      );
      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.status) {
        if (action === "import" && response.status === 409) setResult(null);
        if (typeof data?.error === "string") throw new Error(data.error);
        if (response.status === 413) {
          throw new Error(
            "The server rejected the file because of its size. Try exporting a shorter date range.",
          );
        }
        throw new Error("Could not complete the upload. Please try again.");
      }
      setResult(data);
      if (data.status === "imported") notifyPricingChange();
      if (data.status === "imported" || data.status === "already_imported") {
        setCoverageVersion((version) => version + 1);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not complete the upload. Please try again.",
      );
    } finally {
      setBusy(null);
    }
  }

  return (
    <main className={styles.page}>
      <Seo title="iTrade Imports" />
      <header>
        <h1>iTrade Imports</h1>
        <p>Update MOOYAH recipe prices with an iTrade Product Analysis CSV.</p>
      </header>
      <WeeklyCoverage key={coverageVersion} />
      <section className={styles.panel} aria-labelledby="upload-file">
        <h2 id="upload-file">Upload purchases</h2>
        <div
          className={styles.dropzone}
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault();
            if (busy) return;
            const files = event.dataTransfer.files;
            if (files.length === 1) chooseFile(files[0]);
            else setError("Choose one purchase CSV at a time.");
          }}
        >
          <i
            aria-hidden="true"
            className={file ? "ri-file-list-3-line" : "ri-upload-cloud-2-line"}
          />
          <strong>{file ? file.name : "Drop your purchase CSV here"}</strong>
          <span id="file-help">
            {file
              ? formatter.format(Math.ceil(file.size / 1024)) + " KiB"
              : "iTrade Product Analysis · Up to 128 MiB"}
          </span>
          <span className={styles.browse}>
            {file ? "Choose another file" : "Choose file"}
          </span>
          <input
            id="purchase-csv"
            type="file"
            accept=".csv,text/csv"
            disabled={!!busy}
            aria-label="Choose purchase CSV"
            aria-describedby="file-help"
            onChange={(event) => {
              const selected = event.currentTarget.files?.[0];
              if (selected) chooseFile(selected);
              event.currentTarget.value = "";
            }}
          />
        </div>
        <div className={styles.upload}>
          <span>Matching purchases are skipped automatically.</span>
          {(!result || (result.status === "preview" && !result.canImport)) && (
            <button
              type="button"
              className="btn btn-primary"
              disabled={!file || !!busy}
              onClick={() => upload("preview")}
            >
              {busy === "preview" ? "Checking file…" : "Preview file"}
            </button>
          )}
        </div>
      </section>
      {error && (
        <p role="alert" className="alert alert-danger">
          {error}
        </p>
      )}
      <div aria-live="polite" aria-busy={!!busy}>
        {result && (
          <ImportPreview
            result={result}
            filename={file?.name ?? ""}
            importing={busy === "import"}
            busy={!!busy}
            onImport={() => upload("import")}
          />
        )}
      </div>
      <ItradeReviews key={coverageVersion} importedSha={result?.invoiceSha} />
    </main>
  );
}
