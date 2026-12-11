import { accessFetch } from "@/src/lib/access/client";
export class ApiError extends Error {
  status: number;
  bodyText?: string;

  constructor(message: string, status: number, bodyText?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.bodyText = bodyText;
  }
}

// Always use relative /api/* paths so Next.js rewrites proxy to the backend.
// This avoids CORS entirely and works the same in dev and production.
export const withBase = (path: string) => path;

export async function apiGet<T>(
  path: string,
  options: { signal?: AbortSignal } | AbortSignal = {},
): Promise<T> {
  const res = await accessFetch(withBase(path), {
    credentials: "include",
    signal: "aborted" in options ? options : options.signal,
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new ApiError(
      `GET ${path} failed (${res.status}): ${text || res.statusText}`,
      res.status,
      text,
    );
  }

  return (await res.json()) as T;
}
