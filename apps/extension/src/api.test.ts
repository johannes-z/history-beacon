import { afterEach, describe, expect, test } from "bun:test";
import { Type } from "@sinclair/typebox";
import { api, HttpError, requestJson } from "./api.ts";
import { DEFAULT_SETTINGS, type Settings } from "./store/settings.ts";
import { fakeServer, type Reply } from "./testing/fakes.ts";

const Ok = Type.Object({ ok: Type.Boolean() });
const settings: Settings = {
  ...DEFAULT_SETTINGS,
  installationId: "inst-1234",
  trackingStartedAt: 0,
  serverUrl: "https://hb.example/ignored/path",
  apiKey: "hb_abc_secret",
};

let server: ReturnType<typeof fakeServer> | null = null;
afterEach(() => server?.restore());

function serve(reply: Reply) {
  server = fakeServer(() => reply);
  return server;
}

async function failure(promise: Promise<unknown>): Promise<HttpError> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof HttpError) return err;
    throw err;
  }
  throw new Error("expected an HttpError");
}

describe("requestJson", () => {
  test("sends JSON bodies with a content type and returns the validated body", async () => {
    const s = serve({ status: 200, json: { ok: true } });
    const res = await requestJson("https://hb.example/x", Ok, { method: "POST", body: { a: 1 } });
    expect(res.body).toEqual({ ok: true });
    expect(s.requests[0]?.headers.get("content-type")).toBe("application/json");
    expect(s.requests[0]?.body).toEqual({ a: 1 });
  });

  test("requests without a body carry no content type", async () => {
    const s = serve({ status: 200, json: { ok: true } });
    await requestJson("https://hb.example/x", Ok, { method: "GET" });
    expect(s.requests[0]?.headers.has("content-type")).toBe(false);
  });

  test("304 returns no body", async () => {
    serve({ status: 304 });
    expect(await requestJson("https://hb.example/x", Ok, { method: "GET" })).toMatchObject({
      status: 304,
      body: null,
    });
  });

  test("errors carry the status, the server's error code and Retry-After seconds", async () => {
    serve({ status: 429, json: { code: "rate_limited" }, headers: { "retry-after": "120" } });
    const err = await failure(requestJson("https://hb.example/x", Ok, { method: "GET" }));
    expect([err.status, err.code, err.retryAfterS]).toEqual([429, "rate_limited", 120]);
  });

  test("errors without a JSON code or with an unusable Retry-After map to null", async () => {
    for (const retryAfter of ["0", "soon", "-3"]) {
      serve({ status: 503, headers: { "retry-after": retryAfter } });
      const err = await failure(requestJson("https://hb.example/x", Ok, { method: "GET" }));
      expect([err.status, err.code, err.retryAfterS]).toEqual([503, null, null]);
      server?.restore();
    }
  });

  test("a body that doesn't match the schema is an invalid_response error", async () => {
    serve({ status: 200, json: { ok: "yes" } });
    const err = await failure(requestJson("https://hb.example/x", Ok, { method: "GET" }));
    expect([err.status, err.code]).toEqual([200, "invalid_response"]);
  });
});

describe("api", () => {
  test("sends the key as a bearer token to the server origin's /api/v1", async () => {
    const s = serve({ status: 200, json: { ok: true } });
    await api(settings, Ok, { method: "GET", path: "/ingest/hello", headers: { "x-extra": "1" } });
    const req = s.requests[0];
    expect(req?.url.href).toBe("https://hb.example/api/v1/ingest/hello");
    expect(req?.headers.get("authorization")).toBe("Bearer hb_abc_secret");
    expect(req?.headers.get("x-extra")).toBe("1");
  });

  test("without a server or key nothing is sent", async () => {
    const s = serve({ status: 200, json: { ok: true } });
    for (const partial of [{ apiKey: null }, { serverUrl: null }]) {
      const err = await failure(
        api({ ...settings, ...partial }, Ok, { method: "GET", path: "/x" }),
      );
      expect([err.status, err.code]).toEqual([0, "unconfigured"]);
    }
    expect(s.requests).toEqual([]);
  });
});
