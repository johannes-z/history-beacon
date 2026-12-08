import { describe, expect, test } from "bun:test";
import type { Preferences } from "@hb/shared/preferences";
import { installDom } from "../testing/dom.ts";

installDom();
const { act, waitFor } = await import("@testing-library/react/pure");
const { DEFAULT_PREFERENCES } = await import("@hb/shared/preferences");
const { apiError, json, mockFetch } = await import("../testing/fetch.ts");
const { me } = await import("../testing/fixtures.ts");
const { renderHookWithProviders } = await import("../testing/render.tsx");
const { ApiError } = await import("./api.ts");
const { useMe, usePreferences, useSavePreferences } = await import("./session.ts");

const stored: Preferences = { ...DEFAULT_PREFERENCES, theme: "dark", sessionGapMinutes: 45 };

describe("useMe", () => {
  test("loads the signed-in user and sends its CSRF token with later writes", async () => {
    const requests = mockFetch({
      "GET /api/v1/auth/me": () => json(me({ csrfToken: "token-123" })),
      "PUT /api/v1/preferences": (r) => json(r.body),
    });
    const { result } = renderHookWithProviders(() => ({ me: useMe(), save: useSavePreferences() }));
    await waitFor(() => expect(result.current.me.data?.user.name).toBe("Ada"));
    await act(() => result.current.save.mutateAsync({ theme: "light" }));
    const put = requests.find((r) => r.method === "PUT");
    expect(put?.headers.get("x-csrf-token")).toBe("token-123");
  });

  test("a 401 means signed out and isn't retried", async () => {
    const requests = mockFetch({ "GET /api/v1/auth/me": () => apiError(401, "unauthenticated") });
    const { result } = renderHookWithProviders(() => useMe());
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toBeInstanceOf(ApiError);
    expect(result.current.error instanceof ApiError && result.current.error.status).toBe(401);
    expect(requests).toHaveLength(1);
  });

  test("other failures are retried", async () => {
    let calls = 0;
    mockFetch({
      "GET /api/v1/auth/me": () => (++calls === 1 ? apiError(503, "unavailable") : json(me())),
    });
    const { result } = renderHookWithProviders(() => useMe());
    await waitFor(() => expect(result.current.isSuccess).toBe(true), { timeout: 3000 });
    expect(calls).toBe(2);
  });
});

describe("preferences", () => {
  test("aren't requested until the user is known", async () => {
    const requests = mockFetch({ "GET /api/v1/preferences": () => json(stored) });
    const { result, rerender } = renderHookWithProviders(() => usePreferences(false));
    expect(result.current.fetchStatus).toBe("idle");
    expect(requests).toHaveLength(0);
    rerender();
    expect(requests).toHaveLength(0);
  });

  test("a save sends the full preferences with the patch and shows the server's answer", async () => {
    const requests = mockFetch({
      "GET /api/v1/preferences": () => json(stored),
      "PUT /api/v1/preferences": () => json({ ...stored, columns: ["title"] }),
    });
    const { result } = renderHookWithProviders(() => ({
      prefs: usePreferences(true),
      save: useSavePreferences(),
    }));
    await waitFor(() => expect(result.current.prefs.data).toEqual(stored));
    await act(() => result.current.save.mutateAsync({ columns: ["title", "url"] }));
    expect(requests.find((r) => r.method === "PUT")?.body).toEqual({
      ...stored,
      columns: ["title", "url"],
    });
    await waitFor(() => expect(result.current.prefs.data?.columns).toEqual(["title"]));
  });

  test("a save before anything is loaded starts from the defaults", async () => {
    const requests = mockFetch({ "PUT /api/v1/preferences": (r) => json(r.body) });
    const { result } = renderHookWithProviders(() => useSavePreferences());
    await act(() => result.current.mutateAsync({ language: "de" }));
    expect(requests[0]?.body).toEqual({ ...DEFAULT_PREFERENCES, language: "de" });
  });

  test("a rejected save reports the server's error code", async () => {
    mockFetch({ "PUT /api/v1/preferences": () => apiError(422, "validation") });
    const { result } = renderHookWithProviders(() => useSavePreferences());
    await act(() => result.current.mutateAsync({ sessionGapMinutes: 0 }).catch(() => undefined));
    await waitFor(() => expect(result.current.error).toBeInstanceOf(ApiError));
    expect(result.current.error instanceof ApiError && result.current.error.code).toBe(
      "validation",
    );
  });
});
