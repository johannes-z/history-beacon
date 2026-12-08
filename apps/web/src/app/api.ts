import { treaty } from "@elysiajs/eden";
import type { App } from "@hb/server/src/app.ts";

let csrfToken = "";
export function setCsrfToken(token: string) {
  csrfToken = token;
}

export const client = treaty<App>(location.origin, {
  headers: () => (csrfToken ? { "x-csrf-token": csrfToken } : undefined),
});

/** Typed API client: `api.visits.get({ query })`, `api.devices({ id }).put(body)`. */
export const api = client.api.v1;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly body: unknown,
  ) {
    super(`${status} ${code}`);
  }
}

type EdenResult<T> =
  { data: T; error: null } | { data: null; error: { status: unknown; value: unknown } };

function codeOf(value: unknown): string {
  return value && typeof value === "object" && "code" in value && typeof value.code === "string"
    ? value.code
    : "error";
}

export function loginUrl(opts: { fresh?: boolean } = {}) {
  const returnTo = `${location.pathname}${location.search}`;
  return `/api/v1/auth/login?returnTo=${encodeURIComponent(returnTo)}${opts.fresh ? "&fresh=1" : ""}`;
}

/** Throws ApiError for non-2xx responses; the UI shows the error code through the i18n catalog. */
export async function unwrap<T>(request: Promise<EdenResult<T>>): Promise<T> {
  const res = await request;
  if (res.error) {
    const status = typeof res.error.status === "number" ? res.error.status : 0;
    throw new ApiError(status, codeOf(res.error.value), res.error.value);
  }
  return res.data;
}

/** Bookmarkable export/download links share the visits filter. */
export function exportUrl(path: string, params: Record<string, string | number | undefined>) {
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params))
    if (v !== undefined && v !== "") search.set(k, String(v));
  return `/api/v1${path}?${search.toString()}`;
}
