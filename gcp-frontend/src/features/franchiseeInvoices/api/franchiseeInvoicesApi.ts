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
  UpdateInvoiceStoreRateBody,
} from "./types";

async function parseJsonResponse<T>(res: Response, label: string): Promise<T> {
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`${label} → ${res.status}: ${text || res.statusText}`);
  }
  return (await res.json()) as T;
}

export async function getInvoiceAdmin(): Promise<InvoiceAdminResponse> {
  const path = "/api/rusty/franchisee-invoices/admin";
  const res = await fetch(withBase(path), { credentials: "include" });
  return parseJsonResponse<InvoiceAdminResponse>(res, `GET ${path}`);
}

export async function getInvoiceAdminStore(
  storeId: number,
): Promise<InvoiceAdminStoreResponse> {
  const path = `/api/rusty/franchisee-invoices/admin/stores/${encodeURIComponent(
    String(storeId),
  )}`;
  const res = await fetch(withBase(path), { credentials: "include" });
  return parseJsonResponse<InvoiceAdminStoreResponse>(res, `GET ${path}`);
}

export async function saveInvoiceRunSettings(
  body: SaveInvoiceRunSettingsBody,
): Promise<InvoiceRunSettingsResponse> {
  const path = "/api/rusty/franchisee-invoices/admin/settings";
  const res = await fetch(withBase(path), {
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
  const res = await fetch(withBase(path), { credentials: "include" });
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
  const res = await fetch(withBase(path), {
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
  const res = await fetch(withBase(path), { credentials: "include" });
  return parseJsonResponse<AccountingExportResponse>(res, `GET ${path}`);
}

export async function generateInvoiceRun(
  body: GenerateInvoiceRunBody,
): Promise<GenerateInvoiceRunResponse> {
  const path = "/api/rusty/franchisee-invoices/admin/runs/generate";
  const res = await fetch(withBase(path), {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return parseJsonResponse<GenerateInvoiceRunResponse>(res, `POST ${path}`);
}

export async function generateStoreInvoiceRun(
  storeId: number,
  body: GenerateInvoiceRunBody,
): Promise<GenerateInvoiceRunResponse> {
  const path = `/api/rusty/franchisee-invoices/admin/stores/${encodeURIComponent(
    String(storeId),
  )}/invoices/send`;
  const res = await fetch(withBase(path), {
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
  const res = await fetch(withBase(path), { credentials: "include" });
  return parseJsonResponse<InvoiceDetailResponse>(res, `GET ${path}`);
}

export async function saveInvoiceAdminStoreConfig(
  storeId: number,
  body: SaveInvoiceStoreConfigBody,
): Promise<InvoiceAdminStoreResponse> {
  const path = `/api/rusty/franchisee-invoices/admin/stores/${encodeURIComponent(
    String(storeId),
  )}/config`;
  const res = await fetch(withBase(path), {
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
  const res = await fetch(withBase(path), {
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
  const res = await fetch(withBase(path), {
    method: "PUT",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return parseJsonResponse<InvoiceAdminStoreResponse>(res, `PUT ${path}`);
}
