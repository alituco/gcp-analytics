import { accessFetch } from "@/src/lib/access/client";
import { withBase } from "@/src/lib/api/client";

import type {
  AccountingExportFund,
  AccountingExportResponse,
  AccountingExportSettingsResponse,
  GenerateInvoiceRunBody,
  GenerateInvoiceRunResponse,
  InvoiceDetailResponse,
  InvoiceAdminResponse,
  InvoiceAdminStoreResponse,
  InvoiceRunSettingsResponse,
  SaveInvoiceRunSettingsBody,
  SaveAccountingExportSettingsBody,
  SaveInvoiceStoreConfigBody,
  SaveInvoiceStoreRateBody,
  SendInvoiceTestRunAccepted,
  SendInvoiceTestRunBody,
  SendInvoiceTestRunResponse,
  UpdateInvoiceStoreRateBody,
} from "./types";

class ApiResponseError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ApiResponseError";
  }
}

async function readErrorDetail(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  if (!text) return res.statusText;

  try {
    const payload = JSON.parse(text) as {
      detail?: unknown;
      error?: unknown;
    };
    if (typeof payload.detail === "string" && payload.detail.trim()) {
      return payload.detail.trim();
    }
    if (typeof payload.error === "string" && payload.error.trim()) {
      return payload.error.trim();
    }
  } catch {
    // Preserve non-JSON upstream errors as-is.
  }

  return text;
}

async function parseJsonResponse<T>(res: Response, label: string): Promise<T> {
  if (!res.ok) {
    const detail = await readErrorDetail(res);
    throw new ApiResponseError(
      `${label} → ${res.status}: ${detail}`,
      res.status,
    );
  }
  return (await res.json()) as T;
}

export async function getInvoiceAdmin(): Promise<InvoiceAdminResponse> {
  const path = "/api/rusty/franchisee-invoices/admin";
  const res = await accessFetch(withBase(path), { credentials: "include" });
  return parseJsonResponse<InvoiceAdminResponse>(res, `GET ${path}`);
}

export async function getInvoiceAdminStore(
  storeId: number,
): Promise<InvoiceAdminStoreResponse> {
  const path = `/api/rusty/franchisee-invoices/admin/stores/${encodeURIComponent(
    String(storeId),
  )}`;
  const res = await accessFetch(withBase(path), { credentials: "include" });
  return parseJsonResponse<InvoiceAdminStoreResponse>(res, `GET ${path}`);
}

export async function saveInvoiceRunSettings(
  body: SaveInvoiceRunSettingsBody,
): Promise<InvoiceRunSettingsResponse> {
  const path = "/api/rusty/franchisee-invoices/admin/settings";
  const res = await accessFetch(withBase(path), {
    method: "PUT",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return parseJsonResponse<InvoiceRunSettingsResponse>(res, `PUT ${path}`);
}

export async function getAccountingExportSettings(): Promise<AccountingExportSettingsResponse> {
  const path =
    "/api/rusty/franchisee-invoices/admin/accounting-export/settings";
  const res = await accessFetch(withBase(path), { credentials: "include" });
  return parseJsonResponse<AccountingExportSettingsResponse>(
    res,
    `GET ${path}`,
  );
}

export async function saveAccountingExportSettings(
  body: SaveAccountingExportSettingsBody,
): Promise<AccountingExportSettingsResponse> {
  const path =
    "/api/rusty/franchisee-invoices/admin/accounting-export/settings";
  const res = await accessFetch(withBase(path), {
    method: "PUT",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return parseJsonResponse<AccountingExportSettingsResponse>(
    res,
    `PUT ${path}`,
  );
}

export async function createAccountingExport(input: {
  weekEnd: string;
  fund: AccountingExportFund;
}): Promise<AccountingExportResponse> {
  const params = new URLSearchParams({
    weekEnd: input.weekEnd,
    fund: input.fund,
  });
  const path = `/api/rusty/franchisee-invoices/admin/accounting-export?${params.toString()}`;
  const res = await accessFetch(withBase(path), { credentials: "include" });
  return parseJsonResponse<AccountingExportResponse>(res, `GET ${path}`);
}

export async function generateInvoiceRun(
  body: GenerateInvoiceRunBody,
): Promise<GenerateInvoiceRunResponse> {
  const path = "/api/rusty/franchisee-invoices/admin/runs/generate";
  const res = await accessFetch(withBase(path), {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return parseJsonResponse<GenerateInvoiceRunResponse>(res, `POST ${path}`);
}

export async function sendInvoiceTestRun(
  body: SendInvoiceTestRunBody,
): Promise<SendInvoiceTestRunResponse> {
  const path = "/api/rusty/franchisee-invoices/admin/runs/test-email";
  const requestBody = JSON.stringify(body);
  const initialDeadline = Date.now() + 30 * 60 * 1000;
  let response: SendInvoiceTestRunAccepted | SendInvoiceTestRunResponse | null =
    null;

  while (Date.now() < initialDeadline && response === null) {
    try {
      const res = await accessFetch(withBase(path), {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: requestBody,
      });
      response = await parseJsonResponse<
        SendInvoiceTestRunAccepted | SendInvoiceTestRunResponse
      >(res, `POST ${path}`);
    } catch (error) {
      if (error instanceof ApiResponseError && error.status < 500) {
        throw error;
      }
      await new Promise((resolve) => window.setTimeout(resolve, 2_000));
    }
  }

  if (response === null) {
    throw new Error(
      "Could not confirm whether the test email run started after 30 minutes. Refresh before starting another run.",
    );
  }
  if (!("status" in response)) return response;

  const deadline = Date.now() + 30 * 60 * 1000;
  const statusPath = `${path}/${response.testRunId}`;
  while (Date.now() < deadline) {
    await new Promise((resolve) => window.setTimeout(resolve, 2_000));
    try {
      const statusResponse = await accessFetch(withBase(statusPath), {
        method: "GET",
        credentials: "include",
      });
      response = await parseJsonResponse<
        SendInvoiceTestRunAccepted | SendInvoiceTestRunResponse
      >(statusResponse, `GET ${statusPath}`);
      if (!("status" in response)) return response;
    } catch (error) {
      if (
        error instanceof ApiResponseError &&
        error.status < 500 &&
        error.status !== 429
      ) {
        throw error;
      }
      // A transient proxy/server failure should not unlock production actions
      // while the background test batch may still be delivering.
    }
  }
  throw new Error(
    `Test audit #${response.testRunId} is still running after 30 minutes. Refresh before starting another run.`,
  );
}

export async function generateStoreInvoiceRun(
  storeId: number,
  body: GenerateInvoiceRunBody,
): Promise<GenerateInvoiceRunResponse> {
  const path = `/api/rusty/franchisee-invoices/admin/stores/${encodeURIComponent(
    String(storeId),
  )}/invoices/send`;
  const res = await accessFetch(withBase(path), {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return parseJsonResponse<GenerateInvoiceRunResponse>(res, `POST ${path}`);
}

export async function getInvoiceDetail(
  invoiceId: number,
): Promise<InvoiceDetailResponse> {
  const path = `/api/rusty/franchisee-invoices/admin/invoices/${encodeURIComponent(
    String(invoiceId),
  )}`;
  const res = await accessFetch(withBase(path), { credentials: "include" });
  return parseJsonResponse<InvoiceDetailResponse>(res, `GET ${path}`);
}

export async function saveInvoiceAdminStoreConfig(
  storeId: number,
  body: SaveInvoiceStoreConfigBody,
): Promise<InvoiceAdminStoreResponse> {
  const path = `/api/rusty/franchisee-invoices/admin/stores/${encodeURIComponent(
    String(storeId),
  )}/config`;
  const res = await accessFetch(withBase(path), {
    method: "PUT",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return parseJsonResponse<InvoiceAdminStoreResponse>(res, `PUT ${path}`);
}

export async function saveInvoiceAdminStoreRate(
  storeId: number,
  body: SaveInvoiceStoreRateBody,
): Promise<InvoiceAdminStoreResponse> {
  const path = `/api/rusty/franchisee-invoices/admin/stores/${encodeURIComponent(
    String(storeId),
  )}/rates`;
  const res = await accessFetch(withBase(path), {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return parseJsonResponse<InvoiceAdminStoreResponse>(res, `POST ${path}`);
}

export async function updateInvoiceAdminStoreRate(
  storeId: number,
  kind: "royalty" | "adFund",
  rateId: number,
  body: UpdateInvoiceStoreRateBody,
): Promise<InvoiceAdminStoreResponse> {
  const path = `/api/rusty/franchisee-invoices/admin/stores/${encodeURIComponent(
    String(storeId),
  )}/rates/${encodeURIComponent(kind)}/${encodeURIComponent(String(rateId))}`;
  const res = await accessFetch(withBase(path), {
    method: "PUT",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return parseJsonResponse<InvoiceAdminStoreResponse>(res, `PUT ${path}`);
}
