import { describe, expect, test } from "bun:test";
import { installDom } from "../../testing/dom.ts";

installDom();
const { screen, waitFor } = await import("@testing-library/react/pure");
const { userEvent } = await import("@testing-library/user-event");
const { apiError, json, mockFetch } = await import("../../testing/fetch.ts");
const { renderRoute } = await import("../../testing/render.tsx");
const { JoinPage } = await import("./JoinPage.tsx");

const CODE = "7KQ2M-9XD4H-TRB8W-NZP3F-6CJ1E";

// The page reads the fragment from, and leaves through, the window location; the router runs in memory.
function renderJoin(url = "/join", fragment = "") {
  history.replaceState(null, "", `${url}${fragment}`);
  return renderRoute(JoinPage, { path: "/join", url });
}

async function submitCode(code: string) {
  const user = userEvent.setup();
  await user.type(screen.getByRole("textbox", { name: /sync code/i }), code);
  await user.click(screen.getByRole("button", { name: "Join" }));
}

describe("JoinPage", () => {
  test("reads the code from the fragment, removes it from the URL, then opens History", async () => {
    let finish: (response: Response) => void = () => {};
    const requests = mockFetch({
      "POST /api/v1/auth/join": () => new Promise<Response>((resolve) => (finish = resolve)),
    });

    await renderJoin("/join", `#${CODE}`);

    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0]?.body).toEqual({ syncCode: CODE });
    expect(location.hash).toBe("");
    expect(location.pathname).toBe("/join");
    expect(screen.getByText("Signing in…")).toBeDefined();
    expect(screen.getByText("Filled in from the QR code")).toBeDefined();

    finish(json({ ok: true }));
    await waitFor(() => expect(location.pathname).toBe("/history"));
  });

  test("the join button stays disabled until a code is typed", async () => {
    mockFetch({});
    await renderJoin();
    const button = screen.getByRole("button", { name: "Join" });
    expect(button.hasAttribute("disabled")).toBe(true);
    await userEvent.setup().type(screen.getByRole("textbox", { name: /sync code/i }), "   ");
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(screen.queryByText("Filled in from the QR code")).toBeNull();
  });

  test("names the product and warns that the code works like a password", async () => {
    mockFetch({});
    await renderJoin();
    expect(screen.getByText("History Beacon")).toBeDefined();
    expect(screen.getByText(/works like a password/)).toBeDefined();
  });

  test("submits a typed code trimmed and returns to the requested page", async () => {
    const requests = mockFetch({ "POST /api/v1/auth/join": () => json({ ok: true }) });
    await renderJoin("/join?returnTo=%2Fdashboard%3Frange%3D7d");
    await submitCode(`  ${CODE}  `);
    await waitFor(() => expect(location.pathname).toBe("/dashboard"));
    expect(location.search).toBe("?range=7d");
    expect(requests.map((r) => r.body)).toEqual([{ syncCode: CODE }]);
  });

  test("links to the regular sign-in with the same return path", async () => {
    mockFetch({});
    await renderJoin("/join?returnTo=%2Ftimeline");
    expect(
      screen.getByRole("link", { name: "Sign in with your account instead" }).getAttribute("href"),
    ).toBe("/api/v1/auth/login?returnTo=%2Ftimeline");
  });

  test.each([
    [401, "invalid_sync_code", "This sync code isn't valid. It may have been reset."],
    [429, "rate_limited", "Too many attempts. Try again in a minute."],
    [403, "bad_origin", "Open this page from the server's own address."],
    [422, "validation", "Enter the 25-character sync code."],
    [500, "db_locked", "Joining failed (db_locked)."],
  ])("shows the %i %s error and lets the user retry", async (status, code, message) => {
    mockFetch({ "POST /api/v1/auth/join": () => apiError(status, code) });
    await renderJoin();
    await submitCode(CODE);
    expect(await screen.findByText(message)).toBeDefined();
    expect(location.pathname).toBe("/join");
    expect(screen.getByRole("button", { name: "Join" }).hasAttribute("disabled")).toBe(false);
  });

  test("a network failure shows a generic error", async () => {
    mockFetch({
      "POST /api/v1/auth/join": () => Promise.reject(new TypeError("Failed to fetch")),
    });
    await renderJoin();
    await submitCode(CODE);
    expect(await screen.findByText("Joining failed (error).")).toBeDefined();
  });
});
