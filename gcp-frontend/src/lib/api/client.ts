const API_BASE = (process.env.NEXT_PUBLIC_API_BASE_URL ?? "").replace(
  /\/+$/,
  "",
);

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

export const withBase = (path: string) => {
  // If NEXT_PUBLIC_API_BASE_URL is set, use it.
  // Otherwise use same-origin paths (e.g. /api/...) so Next rewrites can proxy to backend.
  return API_BASE ? `${API_BASE}${path}` : path;
};

export async function apiGet<T>(path: string): Promise<T> {
  const res = await fetch(withBase(path), { credentials: "include" });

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
