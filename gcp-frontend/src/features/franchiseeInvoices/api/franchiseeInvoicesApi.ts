import { withBase } from "@/src/lib/api/client";

import type {
  InvoiceAdminResponse,
  InvoiceAdminStoreResponse,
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
