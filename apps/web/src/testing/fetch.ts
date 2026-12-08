export type RecordedRequest = { method: string; url: URL; headers: Headers; body: unknown };
type Handler = (request: RecordedRequest) => Response | Promise<Response>;

export function json<T>(body: T, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** An API error as the server sends it: an error code, never user-facing text. */
export function apiError(status: number, code: string): Response {
  return json({ code }, status);
}

function bodyOf(init: RequestInit | undefined): unknown {
  return typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
}

/**
 * Replaces `fetch` with handlers keyed by "METHOD /path" (query string ignored) and records every request.
 * An unmatched request rejects, so a test never silently talks to a real server.
 */
export function mockFetch(handlers: Record<string, Handler>): RecordedRequest[] {
  const requests: RecordedRequest[] = [];
  const mock = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.origin);
    const method = (init?.method ?? "GET").toUpperCase();
    const request = { method, url, headers: new Headers(init?.headers), body: bodyOf(init) };
    requests.push(request);
    const handler = handlers[`${method} ${url.pathname}`];
    if (!handler) throw new Error(`Unmocked request: ${method} ${url.pathname}`);
    return handler(request);
  };
  globalThis.fetch = Object.assign(mock, { preconnect: () => {} });
  return requests;
}
