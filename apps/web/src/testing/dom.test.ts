import { describe, expect, test } from "bun:test";
import { installDom } from "./dom.ts";

const native = { fetch, Request, Response, Headers, navigator };

describe("while installed", () => {
  installDom();

  test("DOM globals exist and resolve to one window", () => {
    expect<unknown>(document.defaultView).toBe(globalThis);
    expect<unknown>(window).toBe(globalThis);
    expect(location.origin).toBe("http://localhost");
    expect(globalThis.Response).not.toBe(native.Response);
  });

  test("leaves a zero-delay timer pending when the file ends", () => {
    setTimeout(() => {}, 0);
  });
});

describe("installed again for the next file", () => {
  installDom();

  test("zero-delay timers still fire", async () => {
    const fired = await Promise.race([
      new Promise((resolve) => setTimeout(() => resolve(true), 0)),
      Bun.sleep(500).then(() => false),
    ]);
    expect(fired).toBe(true);
  });
});

// Server tests in the same `bun test` process rely on Bun's own fetch/Request/Response.
test("Bun's globals are restored afterwards", () => {
  expect(Reflect.has(globalThis, "document")).toBe(false);
  expect(Reflect.has(globalThis, "location")).toBe(false);
  expect(Reflect.has(globalThis, "IS_REACT_ACT_ENVIRONMENT")).toBe(false);
  expect(globalThis.fetch).toBe(native.fetch);
  expect(globalThis.Request).toBe(native.Request);
  expect(globalThis.Response).toBe(native.Response);
  expect(globalThis.Headers).toBe(native.Headers);
  expect(globalThis.navigator).toBe(native.navigator);
});
