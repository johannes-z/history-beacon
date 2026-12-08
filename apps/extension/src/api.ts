import { Type, type Static, type TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { PrivacyRules } from "@hb/shared/url";
import { serverOrigin, type Settings } from "./store/settings.ts";

const REQUEST_TIMEOUT_MS = 25_000;

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    readonly retryAfterS: number | null,
  ) {
    super(`HTTP ${status}${code ? ` ${code}` : ""}`);
  }
}

export const Hello = Type.Object({
  device: Type.Object({ id: Type.Integer(), name: Type.String() }),
  profile: Type.Object({ id: Type.Integer(), name: Type.String() }),
  serverTime: Type.Number(),
});
// Display settings are rendering-only: checked leniently with parseDisplay, so they can never fail the rules.
export const IngestConfig = Type.Object({
  rules: PrivacyRules,
  display: Type.Optional(Type.Unknown()),
  publicUrl: Type.String(),
});
export const JoinDevices = Type.Object({
  devices: Type.Array(Type.Object({ id: Type.Integer(), name: Type.String() })),
});
export const Joined = Type.Object({ apiKey: Type.String() });

type Response<S extends TSchema> = { status: number; body: Static<S> | null; headers: Headers };

/** Fetches JSON and checks it against `schema`: the server is outside the extension's trust boundary. */
export async function requestJson<S extends TSchema>(
  url: string,
  schema: S,
  init: { method: string; body?: unknown; headers?: Record<string, string> },
): Promise<Response<S>> {
  const res = await fetch(url, {
    method: init.method,
    headers: {
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      ...init.headers,
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (res.status === 304) return { status: 304, body: null, headers: res.headers };
  const json: unknown = res.headers.get("content-type")?.includes("json") ? await res.json() : null;
  if (!res.ok) {
    const code =
      json && typeof json === "object" && "code" in json && typeof json.code === "string"
        ? json.code
        : null;
    const retry = Number(res.headers.get("retry-after"));
    throw new HttpError(res.status, code, Number.isFinite(retry) && retry > 0 ? retry : null);
  }
  if (!Value.Check(schema, json)) throw new HttpError(res.status, "invalid_response", null);
  return { status: res.status, body: json, headers: res.headers };
}

/** The API key goes only in the Authorization header, never in a URL. */
export function api<S extends TSchema>(
  settings: Settings,
  schema: S,
  init: { method: string; path: string; body?: unknown; headers?: Record<string, string> },
): Promise<Response<S>> {
  const origin = serverOrigin(settings);
  if (!origin || !settings.apiKey) return Promise.reject(new HttpError(0, "unconfigured", null));
  return requestJson(`${origin}/api/v1${init.path}`, schema, {
    method: init.method,
    body: init.body,
    headers: { authorization: `Bearer ${settings.apiKey}`, ...init.headers },
  });
}
