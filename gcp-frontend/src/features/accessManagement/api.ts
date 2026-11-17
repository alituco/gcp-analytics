import { accessFetch } from "@/src/lib/access/client";
import { withBase } from "@/src/lib/api/client";
import { managementError } from "./model";

export async function managementRequest<T>(
  path: string,
  method = "GET",
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await accessFetch(withBase(`/api/access${path}`), {
    method,
    credentials: "include",
    cache: "no-store",
    signal,
    headers:
      body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new Error(managementError(response.status));
  return response.json() as Promise<T>;
}
