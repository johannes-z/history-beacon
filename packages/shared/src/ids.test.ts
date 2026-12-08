import { describe, expect, test } from "bun:test";
import { sha256Hex, uuidv7 } from "./ids.ts";

const UUIDV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("uuidv7", () => {
  test("has the RFC 9562 version 7 layout", () => {
    for (let i = 0; i < 100; i++) expect(uuidv7()).toMatch(UUIDV7);
  });

  test("encodes the millisecond timestamp in the first 48 bits", () => {
    const now = Date.UTC(2026, 11, 7, 12, 0, 0, 123);
    const hex = uuidv7(now).replace(/-/g, "").slice(0, 12);
    expect(Number.parseInt(hex, 16)).toBe(now);
    expect(uuidv7(0).startsWith("00000000-0000-7")).toBe(true);
    expect(uuidv7(2 ** 48 - 1).startsWith("ffffffff-ffff-7")).toBe(true);
  });

  test("sorts by creation time as plain strings", () => {
    const times = [1, 255, 256, 65_536, Date.UTC(2020, 0, 1), Date.UTC(2026, 11, 7)];
    const ids = times.map((t) => uuidv7(t));
    expect([...ids].reverse().sort()).toEqual(ids);
  });

  test("ids from the same millisecond differ", () => {
    const now = Date.now();
    expect(new Set(Array.from({ length: 1000 }, () => uuidv7(now))).size).toBe(1000);
  });
});

describe("sha256Hex", () => {
  test("matches known digests", async () => {
    expect(await sha256Hex("")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(await sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
});
