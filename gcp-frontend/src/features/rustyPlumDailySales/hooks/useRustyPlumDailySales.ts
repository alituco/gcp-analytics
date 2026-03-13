import { useCallback, useState } from "react";

import {
  getRustyPlumRuns,
  downloadRustyPlumDailyFlashPdf,
  runRustyPlumDailySalesReport,
  sendRustyPlumManualReport,
} from "../api/rustyPlumDailySalesApi";
import type {
  RustyPlumDailySalesReportResponse,
  RustyPlumManualSendResponse,
  RustyPlumReportRun,
} from "../api/types";

const getInitialBusiDate = () => new Date().toISOString().slice(0, 10);

export function useRustyPlumDailySales() {
  const [loading, setLoading] = useState(false);
  const [pdfLoading, setPdfLoading] = useState(false);
  const [manualSendLoading, setManualSendLoading] = useState(false);
  const [runsLoading, setRunsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] =
    useState<RustyPlumDailySalesReportResponse | null>(null);
  const [busiDate, setBusiDate] = useState<string>(getInitialBusiDate);
  const [runs, setRuns] = useState<RustyPlumReportRun[]>([]);

  const runReport = useCallback(
    async (storeIds?: number[]) => {
      try {
        setLoading(true);
        setError(null);
        if (!busiDate) {
          throw new Error("Please select a busi_date");
        }
        const payload = await runRustyPlumDailySalesReport(busiDate, storeIds);
        setResult(payload);
      } catch (err) {
        const message = err instanceof Error ? err.message : "Unknown error";
        setError(message);
      } finally {
        setLoading(false);
      }
    },
    [busiDate],
  );

  const downloadPdf = useCallback(
    async (storeIds?: number[]) => {
      try {
        setPdfLoading(true);
        setError(null);
        if (!busiDate) {
          throw new Error("Please select a busi_date");
        }
        await downloadRustyPlumDailyFlashPdf({ asOf: busiDate, storeIds });
      } catch (err) {
        const message = err instanceof Error ? err.message : "Unknown error";
        setError(message);
      } finally {
        setPdfLoading(false);
      }
    },
    [busiDate],
  );

  const sendManual = useCallback(
    async (storeIds?: number[]): Promise<RustyPlumManualSendResponse> => {
      try {
        setManualSendLoading(true);
        setError(null);
        if (!busiDate) {
          throw new Error("Please select a busi_date");
        }
        return await sendRustyPlumManualReport({ asOf: busiDate, storeIds });
      } catch (err) {
        const message = err instanceof Error ? err.message : "Unknown error";
        setError(message);
        throw err;
      } finally {
        setManualSendLoading(false);
      }
    },
    [busiDate],
  );

  const loadRuns = useCallback(async (limit = 10) => {
    try {
      setRunsLoading(true);
      setError(null);
      const data = await getRustyPlumRuns(limit);
      setRuns(data);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown error";
      setError(message);
    } finally {
      setRunsLoading(false);
    }
  }, []);

  return {
    loading,
    pdfLoading,
    manualSendLoading,
    runsLoading,
    error,
    result,
    runs,
    busiDate,
    setBusiDate,
    runReport,
    downloadPdf,
    sendManual,
    loadRuns,
    setError,
  };
}
