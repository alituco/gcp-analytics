const API_BASE = (process.env.NEXT_PUBLIC_API_BASE_URL ?? "").replace(
  /\/+$/,
  "",
);

const IS_PROD = process.env.NODE_ENV === "production";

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
  // In production we MUST use same-origin paths (e.g. /api/...) so Next rewrites can proxy
  // to the backend and cookies remain first-party.
  //
  // In development we allow NEXT_PUBLIC_API_BASE_URL to point directly at the backend.
  if (IS_PROD) return path;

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
