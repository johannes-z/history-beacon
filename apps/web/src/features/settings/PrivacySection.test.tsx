import { describe, expect, test } from "bun:test";
import type { Preferences } from "@hb/shared/preferences";
import type { api } from "../../app/api.ts";
import { fakeHeights, installDom } from "../../testing/dom.ts";
import type { RecordedRequest } from "../../testing/fetch.ts";
import type { DevicesData } from "./queries.ts";

installDom();
fakeHeights({ clientHeight: 400, offsetHeight: 44 });
const { screen, waitFor, within } = await import("@testing-library/react/pure");
const { userEvent } = await import("@testing-library/user-event");
const { Toaster } = await import("@fluentui/react-components");
const { apiError, json, mockFetch } = await import("../../testing/fetch.ts");
const { devices, T0 } = await import("../../testing/fixtures.ts");
const { renderWithProviders, TEST_PREFERENCES } = await import("../../testing/render.tsx");
const { PrivacySection } = await import("./PrivacySection.tsx");
const { TOASTER_ID } = await import("./ui.tsx");

type Exclusions = NonNullable<Awaited<ReturnType<typeof api.exclusions.get>>["data"]>;
type QueryParams = NonNullable<Awaited<ReturnType<(typeof api)["query-params"]["get"]>>["data"]>;
type Handlers = Parameters<typeof mockFetch>[0];

const withProfiles: DevicesData = {
  ...devices,
  profiles: [
    {
      id: 10,
      deviceId: 1,
      name: "Work",
      nameSource: "user",
      detectedName: "Default",
      browser: "chrome",
      browserVersion: "131",
      lastSeenAt: T0,
      syncIntervalMs: 60_000,
      trackingEnabled: true,
      tracked: true,
    },
  ],
};

const exclusions: Exclusions = {
  items: [
    { id: 5, kind: "suffix", value: "bank.com", profileId: null, createdAt: T0 },
    {
      id: 6,
      kind: "pattern",
      value: "https://example.org/private/*",
      profileId: 10,
      createdAt: T0,
    },
  ],
};

const params: QueryParams = {
  items: [
    { id: 1, domain: "youtube.com", param: "v" },
    { id: 2, domain: null, param: "page" },
  ],
};

function renderPrivacy(handlers: Handlers = {}, prefs: Partial<Preferences> = {}) {
  const requests = mockFetch({
    "GET /api/v1/exclusions": () => json(exclusions),
    "GET /api/v1/devices": () => json(withProfiles),
    "GET /api/v1/query-params": () => json(params),
    ...handlers,
  });
  renderWithProviders(
    <>
      <Toaster toasterId={TOASTER_ID} />
      <PrivacySection />
    </>,
    { prefs: { ...TEST_PREFERENCES, ...prefs } },
  );
  return { requests, user: userEvent.setup({ delay: null }) };
}

const sent = (requests: RecordedRequest[], method: string, path: string) =>
  requests.filter((r) => r.method === method && r.url.pathname === path).map((r) => r.body);

/** The settings card whose heading is `title`. */
function cardElement(title: string) {
  const element = screen.getByRole("heading", { name: title }).closest(".fui-Card");
  if (!(element instanceof HTMLElement)) throw new Error(`No card ${title}`);
  return element;
}

const card = (title: string) => within(cardElement(title));

async function choose(
  user: ReturnType<typeof userEvent.setup>,
  dropdown: HTMLElement,
  option: string,
) {
  await user.click(dropdown);
  await user.click(await screen.findByRole("option", { name: option }));
}

describe("excluded sites", () => {
  test("lists each rule with its kind, value and scope", async () => {
    renderPrivacy();
    const table = await screen.findByRole("table", { name: "Excluded sites" });
    const rows = () =>
      within(table)
        .getAllByRole("row")
        .slice(1)
        .map((r) =>
          within(r)
            .getAllByRole("cell")
            .slice(0, 3)
            .map((c) => c.textContent),
        );
    // The profile name appears once the device list has loaded.
    await waitFor(() =>
      expect(rows()).toEqual([
        ["Domain and subdomains", "bank.com", "All browsers"],
        ["URL pattern", "https://example.org/private/*", "Work"],
      ]),
    );
  });

  test("adds a rule for all browsers and confirms it", async () => {
    const { requests, user } = renderPrivacy({
      "POST /api/v1/exclusions": () => json({ created: true, deleted: 0 }),
    });
    const exclusionsCard = card("Excluded sites");
    const add = exclusionsCard.getByRole("button", { name: "Add exclusion" });
    expect(add.hasAttribute("disabled")).toBe(true);
    await choose(
      user,
      exclusionsCard.getByRole("combobox", { name: "Match" }),
      "Domain and subdomains",
    );
    const value = exclusionsCard.getByRole("textbox", { name: /Value/ });
    expect(value.getAttribute("placeholder")).toBe("example.com");
    await user.type(value, "  bank.com ");
    await user.click(add);
    expect(await screen.findByText("Exclusion added")).toBeDefined();
    expect(sent(requests, "POST", "/api/v1/exclusions")).toEqual([
      { kind: "suffix", value: "bank.com", deleteExisting: false },
    ]);
    expect(value.getAttribute("value")).toBe("");
  });

  test("a rule for one browser profile carries its id", async () => {
    const { requests, user } = renderPrivacy({
      "POST /api/v1/exclusions": () => json({ created: false, deleted: 0 }),
    });
    const exclusionsCard = card("Excluded sites");
    await waitFor(() => expect(screen.getAllByText("Work").length).toBeGreaterThan(0));
    await choose(user, exclusionsCard.getByRole("combobox", { name: "Applies to" }), "Work");
    await user.type(exclusionsCard.getByRole("textbox", { name: /Value/ }), "mail.example.com");
    await user.click(exclusionsCard.getByRole("button", { name: "Add exclusion" }));
    expect(await screen.findByText("This exclusion already exists")).toBeDefined();
    expect(sent(requests, "POST", "/api/v1/exclusions")).toEqual([
      { kind: "host", value: "mail.example.com", profileId: 10, deleteExisting: false },
    ]);
  });

  test("deleting matching history needs a confirmation", async () => {
    const { requests, user } = renderPrivacy({
      "POST /api/v1/exclusions": () => json({ created: true, deleted: 12 }),
    });
    const exclusionsCard = card("Excluded sites");
    await user.type(exclusionsCard.getByRole("textbox", { name: /Value/ }), "ads.example.com");
    await user.click(
      exclusionsCard.getByRole("checkbox", { name: "Also delete existing matching history" }),
    );
    await user.click(exclusionsCard.getByRole("button", { name: "Add exclusion" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Delete matching history?" }));
    expect(requests.filter((r) => r.method === "POST")).toHaveLength(0);
    await user.click(dialog.getByRole("button", { name: "Add and delete" }));
    await waitFor(() =>
      expect(sent(requests, "POST", "/api/v1/exclusions")).toEqual([
        { kind: "host", value: "ads.example.com", deleteExisting: true },
      ]),
    );
    expect(await screen.findByText("Exclusion added, 12 visits deleted")).toBeDefined();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  test("cancelling the confirmation adds nothing", async () => {
    const { requests, user } = renderPrivacy();
    const exclusionsCard = card("Excluded sites");
    await user.type(exclusionsCard.getByRole("textbox", { name: /Value/ }), "x.com");
    await user.click(
      exclusionsCard.getByRole("checkbox", { name: "Also delete existing matching history" }),
    );
    await user.click(exclusionsCard.getByRole("button", { name: "Add exclusion" }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.click(dialog.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(requests.filter((r) => r.method === "POST")).toHaveLength(0);
  });

  test("a rejected rule shows the reason", async () => {
    const { user } = renderPrivacy({
      "POST /api/v1/exclusions": () => apiError(422, "validation"),
    });
    const exclusionsCard = card("Excluded sites");
    await user.type(exclusionsCard.getByRole("textbox", { name: /Value/ }), "not a host");
    await user.click(exclusionsCard.getByRole("button", { name: "Add exclusion" }));
    expect(await screen.findByText("Some values are invalid.")).toBeDefined();
  });

  test("removing a rule asks first, then deletes it", async () => {
    const { requests, user } = renderPrivacy({
      "DELETE /api/v1/exclusions/5": () => json({ ok: true }),
    });
    const table = await screen.findByRole("table", { name: "Excluded sites" });
    const [first] = within(table).getAllByRole("button", { name: "Delete" });
    if (!first) throw new Error("no delete button");
    await user.click(first);
    const dialog = within(await screen.findByRole("dialog", { name: "Remove this exclusion?" }));
    expect(dialog.getByText("Visits to “bank.com” will be recorded again.")).toBeDefined();
    await user.click(dialog.getByRole("button", { name: "Delete" }));
    expect(await screen.findByText("Exclusion removed")).toBeDefined();
    expect(
      requests.some((r) => r.method === "DELETE" && r.url.pathname === "/api/v1/exclusions/5"),
    ).toBe(true);
  });
});

describe("rule preview", () => {
  test.each([
    [
      { ok: true, url: "https://example.com/page", host: "example.com", domain: "example.com" },
      "Recorded as: https://example.com/page",
    ],
    [{ ok: false, reason: "local_network" }, "Not recorded: local network address."],
    [{ ok: false, reason: "sensitive_route" }, "Not recorded: sign-in or password page."],
    [{ ok: false, reason: "rule" }, "Not recorded: matches an exclusion."],
    [{ ok: false, reason: "future_reason" }, "Not recorded: future_reason."],
  ])("shows how a URL would be recorded: %p", async (result, text) => {
    const { requests, user } = renderPrivacy({
      "POST /api/v1/exclusions/preview": () => json(result),
    });
    const panel = screen.getByRole("region", { name: "Test a URL" });
    const preview = within(panel);
    const test = preview.getByRole("button", { name: "Test" });
    expect(test.hasAttribute("disabled")).toBe(true);
    await user.type(
      preview.getByRole("textbox", { name: "URL" }),
      " https://example.com/page?utm=1#top ",
    );
    await user.click(test);
    await waitFor(() => expect(panel.textContent).toContain(text));
    expect(sent(requests, "POST", "/api/v1/exclusions/preview")).toEqual([
      { url: "https://example.com/page?utm=1#top" },
    ]);
  });
});

describe("allowed query parameters", () => {
  test("lists rules per site and for all sites", async () => {
    renderPrivacy();
    const table = await screen.findByRole("table", { name: "Allowed query parameters" });
    expect(
      within(table)
        .getAllByRole("row")
        .slice(1)
        .map((r) =>
          within(r)
            .getAllByRole("cell")
            .slice(0, 2)
            .map((c) => c.textContent),
        ),
    ).toEqual([
      ["youtube.com", "v"],
      ["All sites", "page"],
    ]);
  });

  test("an empty site allows the parameter everywhere", async () => {
    const { requests, user } = renderPrivacy({
      "POST /api/v1/query-params": () => json({ created: true }),
    });
    const paramsCard = card("URL cleaning");
    const allow = paramsCard.getByRole("button", { name: "Allow" });
    expect(allow.hasAttribute("disabled")).toBe(true);
    await user.type(paramsCard.getByRole("textbox", { name: /Parameter/ }), " q ");
    await user.click(allow);
    expect(await screen.findByText("Parameter allowed")).toBeDefined();
    await user.type(paramsCard.getByRole("textbox", { name: /Site/ }), " google.com ");
    await user.type(paramsCard.getByRole("textbox", { name: /Parameter/ }), "q");
    await user.click(allow);
    await waitFor(() =>
      expect(sent(requests, "POST", "/api/v1/query-params")).toEqual([
        { domain: null, param: "q" },
        { domain: "google.com", param: "q" },
      ]),
    );
  });

  test("an existing rule is reported, and rules can be removed", async () => {
    const { requests, user } = renderPrivacy({
      "POST /api/v1/query-params": () => json({ created: false }),
      "DELETE /api/v1/query-params/2": () => json({ ok: true }),
    });
    const paramsCard = card("URL cleaning");
    await user.type(paramsCard.getByRole("textbox", { name: /Parameter/ }), "v");
    await user.click(paramsCard.getByRole("button", { name: "Allow" }));
    expect(await screen.findByText("This parameter is already allowed")).toBeDefined();
    const table = await screen.findByRole("table", { name: "Allowed query parameters" });
    const deletes = within(table).getAllByRole("button", { name: "Delete" });
    const second = deletes[1];
    if (!second) throw new Error("no delete button");
    await user.click(second);
    expect(await screen.findByText("Parameter removed")).toBeDefined();
    expect(requests.some((r) => r.method === "DELETE" && r.url.pathname.endsWith("/2"))).toBe(true);
  });
});

describe("recording settings", () => {
  test("show the saved values", () => {
    renderPrivacy({}, { keepFragment: true, excludeLocalNetwork: false, sessionGapMinutes: 45 });
    const recording = card("Recording");
    expect(
      recording
        .getByRole("switch", { name: "Keep URL fragments (#section)" })
        .hasAttribute("checked"),
    ).toBe(true);
    expect(
      recording
        .getByRole("switch", { name: "Delete history automatically" })
        .hasAttribute("checked"),
    ).toBe(false);
    expect(recording.getByRole("spinbutton", { name: /Session gap/ }).getAttribute("value")).toBe(
      "45",
    );
  });

  test("invalid numbers block saving and explain the range", async () => {
    const { user } = renderPrivacy();
    const recording = card("Recording");
    const gap = recording.getByRole("spinbutton", { name: /Session gap/ });
    await user.clear(gap);
    await user.type(gap, "1441");
    expect(recording.getByText("Enter a whole number from 1 to 1440.")).toBeDefined();
    expect(recording.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
    await user.clear(gap);
    await user.type(gap, "2.5");
    expect(recording.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
    await user.click(recording.getByRole("switch", { name: "Delete history automatically" }));
    const days = recording.getByRole("spinbutton", { name: /Keep history for/ });
    await user.clear(days);
    await user.type(days, "0");
    expect(recording.getByText("Enter a whole number from 1 to 36500.")).toBeDefined();
  });

  test("saves the switches and the session gap with the other preferences", async () => {
    const { requests, user } = renderPrivacy({
      "PUT /api/v1/preferences": (r) => json(r.body),
    });
    const recording = card("Recording");
    await user.click(recording.getByRole("switch", { name: "Keep URL fragments (#section)" }));
    const gap = recording.getByRole("spinbutton", { name: /Session gap/ });
    await user.clear(gap);
    await user.type(gap, "15");
    await user.click(recording.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Saved")).toBeDefined();
    expect(sent(requests, "PUT", "/api/v1/preferences")).toEqual([
      expect.objectContaining({ keepFragment: true, sessionGapMinutes: 15, retentionDays: null }),
    ]);
  });

  test("shortening retention asks before deleting older history", async () => {
    const { requests, user } = renderPrivacy(
      { "PUT /api/v1/preferences": (r) => json(r.body) },
      { retentionDays: 365 },
    );
    const recording = card("Recording");
    const days = recording.getByRole("spinbutton", { name: /Keep history for/ });
    await user.clear(days);
    await user.type(days, "30");
    await user.click(recording.getByRole("button", { name: "Save" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Delete older history?" }));
    expect(requests.filter((r) => r.method === "PUT")).toHaveLength(0);
    await user.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(sent(requests, "PUT", "/api/v1/preferences")).toEqual([
        expect.objectContaining({ retentionDays: 30 }),
      ]),
    );
  });

  test("turning retention off saves without asking", async () => {
    const { requests, user } = renderPrivacy(
      { "PUT /api/v1/preferences": (r) => json(r.body) },
      { retentionDays: 365 },
    );
    const recording = card("Recording");
    await user.click(recording.getByRole("switch", { name: "Delete history automatically" }));
    await user.click(recording.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(sent(requests, "PUT", "/api/v1/preferences")).toEqual([
        expect.objectContaining({ retentionDays: null }),
      ]),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
