import { describe, expect, test } from "bun:test";
import { createTranslator, resolveLanguage, type CatalogOf } from "./i18n.ts";
import type { Language } from "./preferences.ts";

const en = {
  greeting: "Hello {name}, you have {count} new {name} messages",
  plain: "No {placeholders} filled",
  visits: { one: "{count} visit", other: "{count} visits" },
} as const;

const de: CatalogOf<typeof en> = {
  greeting: "Hallo {name}, du hast {count} neue Nachrichten",
  plain: "Keine {placeholders} gefüllt",
  visits: { one: "{count} Besuch", other: "{count} Besuche" },
};

describe("createTranslator", () => {
  const t = createTranslator(en, "en");

  test("fills every occurrence of each named placeholder", () => {
    expect(t("greeting", { name: "Ada", count: 3 })).toBe("Hello Ada, you have 3 new Ada messages");
  });

  test("leaves unknown placeholders as written and returns templates unchanged without params", () => {
    expect(t("greeting", { name: "Ada" })).toBe("Hello Ada, you have {count} new Ada messages");
    expect(t("plain")).toBe("No {placeholders} filled");
  });

  test.each([
    [0, "0 visits"],
    [1, "1 visit"],
    [2, "2 visits"],
    [1.5, "1.5 visits"],
  ])("English plural for %p", (count, text) => {
    expect(t("visits", { count })).toBe(text);
  });

  test.each([
    [0, "0 Besuche"],
    [1, "1 Besuch"],
    [21, "21 Besuche"],
  ])("German plural for %p", (count, text) => {
    expect(createTranslator(de, "de")("visits", { count })).toBe(text);
  });

  test("a numeric string count selects the plural form too", () => {
    expect(t("visits", { count: "1" })).toBe("1 visit");
  });

  test("a plural without a count uses the other form", () => {
    expect(t("visits")).toBe("{count} visits");
  });

  test("a key missing at runtime throws instead of rendering nothing", () => {
    const loose: Record<string, string> = { a: "A" };
    expect(() => createTranslator(loose, "en")("b")).toThrow("Missing message b");
  });
});

describe("catalog parity", () => {
  test("a missing, extra or wrongly shaped German message is a type error", () => {
    // @ts-expect-error missing "visits"
    const missing: CatalogOf<typeof en> = { greeting: "", plain: "" };
    const extra: CatalogOf<typeof en> = {
      ...de,
      // @ts-expect-error unknown key
      unknown: "",
    };
    // @ts-expect-error a plural message must stay plural
    const shape: CatalogOf<typeof en> = { ...de, visits: "Besuche" };
    expect([missing, extra, shape]).toHaveLength(3);
  });
});

describe("resolveLanguage", () => {
  test("an explicit preference ignores the system languages", () => {
    expect(resolveLanguage("en", ["de-DE"])).toBe("en");
    expect(resolveLanguage("de", ["en-US"])).toBe("de");
  });

  test.each<[string[], Language]>([
    [["fr-FR", "de-AT", "en-US"], "de"],
    [["en-GB", "de-DE"], "en"],
    [["DE-ch"], "de"],
    [["de"], "de"],
    [["fr", "it"], "en"],
    [[], "en"],
  ])("system with %p picks %s", (languages, expected) => {
    expect(resolveLanguage("system", languages)).toBe(expected);
  });
});
