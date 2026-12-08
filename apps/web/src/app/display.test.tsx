import { afterEach, describe, expect, test } from "bun:test";
import type { Preferences } from "@hb/shared/preferences";
import { installDom } from "../testing/dom.ts";

installDom();
const { renderHook } = await import("@testing-library/react/pure");
const { DEFAULT_PREFERENCES } = await import("@hb/shared/preferences");
const { renderHookWithProviders, TEST_PREFERENCES } = await import("../testing/render.tsx");
const { useDisplay, useT } = await import("./display.tsx");
const { shellMessages } = await import("./messages.ts");

function setSystemLanguages(languages: string[]) {
  Object.defineProperty(navigator, "languages", { value: languages, configurable: true });
}

afterEach(() => {
  Reflect.deleteProperty(navigator, "languages");
});

function renderDisplay(prefs: Preferences) {
  return renderHookWithProviders(() => ({ display: useDisplay(), t: useT(shellMessages) }), {
    prefs,
  }).result.current;
}

describe("DisplayProvider", () => {
  test("the system language picks the first supported browser language", () => {
    setSystemLanguages(["fr-FR", "de-AT", "en-US"]);
    const { display, t } = renderDisplay({ ...DEFAULT_PREFERENCES, timeZone: "UTC" });
    expect(display.language).toBe("de");
    expect(display.format.locale).toBe("de-AT");
    expect(t("nav.history")).toBe("Verlauf");
  });

  test("falls back to English when no browser language is supported", () => {
    setSystemLanguages(["fr-FR", "it"]);
    const { display, t } = renderDisplay({ ...DEFAULT_PREFERENCES, timeZone: "UTC" });
    expect(display.language).toBe("en");
    expect(t("nav.history")).toBe("History");
  });

  test("an explicit language and formatting preferences win over the browser", () => {
    setSystemLanguages(["de-DE"]);
    const { display, t } = renderDisplay({
      ...TEST_PREFERENCES,
      language: "en",
      regionFormat: "en-GB",
      dateStyle: "iso",
      timeZone: "Asia/Tokyo",
    });
    expect(display.language).toBe("en");
    expect(display.format.locale).toBe("en-GB");
    expect(display.format.date(Date.UTC(2026, 11, 31, 20))).toBe("2027-01-01");
    expect(t("state.error", { code: "x" })).toBe("Something went wrong (x).");
  });

  test("German translations interpolate too", () => {
    const { t } = renderDisplay({ ...TEST_PREFERENCES, language: "de" });
    expect(t("auth.error", { code: "denied" })).toBe("Anmeldung fehlgeschlagen (denied).");
  });

  test("exposes the preferences it was given", () => {
    const prefs = { ...TEST_PREFERENCES, columns: ["title" as const] };
    expect(renderDisplay(prefs).display.prefs).toBe(prefs);
  });
});

test("useDisplay outside the provider is a programming error", () => {
  expect(() => renderHook(() => useDisplay())).toThrow("useDisplay outside DisplayProvider");
});
