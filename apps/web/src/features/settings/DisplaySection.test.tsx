import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import type { Preferences } from "@hb/shared/preferences";
import { installDom } from "../../testing/dom.ts";

installDom();
const { screen, waitFor, within } = await import("@testing-library/react/pure");
const { userEvent } = await import("@testing-library/user-event");
const { Toaster } = await import("@fluentui/react-components");
const { apiError, json, mockFetch } = await import("../../testing/fetch.ts");
const { T0 } = await import("../../testing/fixtures.ts");
const { renderWithProviders, TEST_PREFERENCES } = await import("../../testing/render.tsx");
const { DisplaySection } = await import("./DisplaySection.tsx");
const { TOASTER_ID } = await import("./ui.tsx");

// The preview formats "now"; a fixed clock makes its values predictable.
beforeAll(() => setSystemTime(new Date(T0)));
afterAll(() => setSystemTime());

function renderDisplay(
  put: Parameters<typeof mockFetch>[0][string] = (r) => json(r.body),
  prefs: Partial<Preferences> = {},
) {
  const requests = mockFetch({ "PUT /api/v1/preferences": put });
  renderWithProviders(
    <>
      <Toaster toasterId={TOASTER_ID} />
      <DisplaySection />
    </>,
    { prefs: { ...TEST_PREFERENCES, ...prefs } },
  );
  return { requests, user: userEvent.setup({ delay: null }) };
}

type User = ReturnType<typeof userEvent.setup>;

async function choose(user: User, dropdown: string, option: string) {
  await user.click(screen.getByRole("combobox", { name: dropdown }));
  await user.click(await screen.findByRole("option", { name: option }));
}

/** The preview's values by label, or null when it's hidden. */
function preview() {
  const region = screen.queryByRole("region", { name: "Preview" });
  if (!region) return null;
  return Object.fromEntries(
    Array.from(region.querySelectorAll("dt"), (dt) => [
      dt.textContent,
      dt.nextElementSibling?.textContent,
    ]),
  );
}

const button = (name: string) => screen.getByRole("button", { name });

/** A theme choice; the theme cards are radios labelled by the theme's name. */
function theme(name: string) {
  const radio = within(screen.getByRole("radiogroup", { name: "Theme" })).getByRole("radio", {
    name,
  });
  if (!(radio instanceof HTMLInputElement)) throw new Error(`No theme ${name}`);
  return radio;
}
const disabled = (name: string) => button(name).hasAttribute("disabled");

describe("DisplaySection", () => {
  test("shows the saved preferences and a preview of them", () => {
    renderDisplay();
    expect(theme("System").checked).toBe(true);
    expect(theme("Light").checked).toBe(false);
    expect(screen.getByRole("combobox", { name: "Display language" }).textContent).toBe("English");
    expect(screen.getByRole("combobox", { name: "Region format" }).getAttribute("value")).toBe(
      "en-US",
    );
    expect(screen.getByRole("combobox", { name: "First day of the week" }).textContent).toBe(
      "Region format (Sunday)",
    );
    expect(preview()).toEqual({
      "Region format": "en-US",
      "Time zone": "UTC",
      Date: expect.stringContaining("2026"),
      Time: "09:30 AM",
      "Date and time": "Dec 7, 2026 09:30 AM",
      Number: "1,234,567.89",
      Duration: "1h 13m",
      "Weeks start on": "Sunday",
    });
    expect(disabled("Save")).toBe(true);
    expect(disabled("Discard changes")).toBe(true);
  });

  test("the preview follows the draft before it's saved", async () => {
    const { requests, user } = renderDisplay();
    await choose(user, "Date format", "YYYY-MM-DD, ISO 8601 (2026-12-07)");
    await choose(user, "Clock", "24-hour");
    await choose(user, "First day of the week", "Monday");
    expect(preview()).toMatchObject({
      Date: "2026-12-07",
      Time: "09:30",
      "Weeks start on": "Monday",
    });
    expect(requests).toEqual([]);
  });

  test("each date and number format shows today's date or a sample number in its style", async () => {
    const { user } = renderDisplay();
    await user.click(screen.getByRole("combobox", { name: "Date format" }));
    expect((await screen.findAllByRole("option")).map((o) => o.textContent)).toEqual([
      "Region format (Dec 7, 2026)",
      "YYYY-MM-DD, ISO 8601 (2026-12-07)",
      "DD.MM.YYYY (07.12.2026)",
      "DD/MM/YYYY (07/12/2026)",
      "MM/DD/YYYY (12/07/2026)",
      "DD-MM-YYYY (07-12-2026)",
      "MM-DD-YYYY (12-07-2026)",
    ]);
    await user.click(screen.getByRole("option", { name: "DD.MM.YYYY (07.12.2026)" }));
    await user.click(screen.getByRole("combobox", { name: "Number format" }));
    expect((await screen.findAllByRole("option")).map((o) => o.textContent)).toEqual([
      "Region format (1,234.5)",
      "1,234.5",
      "1.234,5",
      "1 234,5",
      "1'234.5",
    ]);
    await user.click(screen.getByRole("option", { name: "1.234,5" }));
    expect(preview()).toMatchObject({
      Date: "07.12.2026",
      "Date and time": "07.12.2026 09:30 AM",
      Number: "1.234.567,89",
    });
  });

  test("saves the draft and confirms it", async () => {
    const { requests, user } = renderDisplay();
    await user.click(theme("Dark"));
    await choose(user, "Number format", "1'234.5");
    await choose(user, "Display language", "Deutsch");
    expect(disabled("Save")).toBe(false);
    await user.click(button("Save"));
    expect(await screen.findByText("Saved")).toBeDefined();
    expect(requests.map((r) => r.body)).toEqual([
      expect.objectContaining({
        theme: "dark",
        language: "de",
        regionFormat: "en-US",
        numberFormat: "apostrophe-dot",
      }),
    ]);
  });

  test("discarding returns to the saved values", async () => {
    const { user } = renderDisplay();
    await user.click(theme("Light"));
    expect(theme("Light").checked).toBe(true);
    await user.click(button("Discard changes"));
    expect(theme("System").checked).toBe(true);
    expect(disabled("Save")).toBe(true);
  });

  test("a whole theme card, sample included, picks its theme", async () => {
    const { user } = renderDisplay();
    await user.click(screen.getByText("Dark"));
    expect(theme("Dark").checked).toBe(true);
    expect(theme("System").checked).toBe(false);
    expect(disabled("Save")).toBe(false);
  });

  test("an empty region falls back to the language's locale", async () => {
    const { user } = renderDisplay();
    await user.clear(screen.getByRole("combobox", { name: "Region format" }));
    expect(
      screen.getByText("A language tag such as en-GB or de-AT. Empty uses en-US."),
    ).toBeDefined();
    expect(disabled("Save")).toBe(false);
  });

  test("a suggested region can be picked", async () => {
    const { user } = renderDisplay();
    await user.click(screen.getByRole("combobox", { name: "Region format" }));
    await user.click(await screen.findByRole("option", { name: /\(de-AT\)$/ }));
    await waitFor(() => expect(preview()?.["Region format"]).toBe("de-AT"));
    expect(preview()?.["Weeks start on"]).toBe("Montag");
  });

  test("a suggested time zone changes the preview", async () => {
    const { user } = renderDisplay();
    const zone = screen.getByRole("combobox", { name: "Time zone" });
    await user.clear(zone);
    await user.click(zone);
    const options = within(await screen.findByRole("listbox")).getAllByRole("option");
    expect(options.length).toBe(50);
    await user.click(screen.getByRole("option", { name: "Africa/Cairo" }));
    await waitFor(() => expect(preview()?.["Time zone"]).toBe("Africa/Cairo"));
    expect(preview()?.Time).toBe("11:30 AM");
  });

  test("a rejected save shows why", async () => {
    const { user } = renderDisplay(() => apiError(422, "validation"));
    await user.click(theme("Dark"));
    await user.click(button("Save"));
    expect(await screen.findByText("Some values are invalid.")).toBeDefined();
  });
});
