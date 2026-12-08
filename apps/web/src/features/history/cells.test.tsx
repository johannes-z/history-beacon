import { describe, expect, test } from "bun:test";
import { createFormatter } from "@hb/shared/format";
import { DEFAULT_DISPLAY } from "@hb/shared/preferences";
import { installDom } from "../../testing/dom.ts";
import { T0, visit } from "../../testing/fixtures.ts";

installDom();
const { screen, waitFor } = await import("@testing-library/react/pure");
const { userEvent } = await import("@testing-library/user-event");
const { useState } = await import("react");
const { renderRoute, renderWithProviders } = await import("../../testing/render.tsx");
const { DetailsButton, ExpandButton, FilterLink, isWebUrl, oneOf, PageLink, timeRange } =
  await import("./cells.tsx");

describe("PageLink", () => {
  test.each(["https://bun.sh/docs", "http://example.com/", "HTTPS://EXAMPLE.COM/"])(
    "%s opens in a new tab without opener or referrer",
    (url) => {
      renderWithProviders(<PageLink url={url}>Docs</PageLink>);
      const link = screen.getByRole("link", { name: "Docs" });
      expect(link.getAttribute("href")).toBe(url);
      expect(link.getAttribute("target")).toBe("_blank");
      expect(link.getAttribute("rel")).toBe("noopener noreferrer");
      expect(link.getAttribute("title")).toBe(`${url} (Open in new tab)`);
    },
  );

  test.each([
    "javascript:alert(1)",
    "file:///etc/passwd",
    "chrome://settings",
    "data:text/html,<b>x</b>",
    " https://leading-space.example/",
  ])("%s is shown as text, never as a link", (url) => {
    renderWithProviders(<PageLink url={url}>Page</PageLink>);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("Page")).toBeDefined();
  });

  test("isWebUrl and oneOf narrow untrusted strings", () => {
    expect(isWebUrl("https://a.com")).toBe(true);
    expect(isWebUrl("ftp://a.com")).toBe(false);
    expect(oneOf(["a", "b"], "b")).toBe(true);
    expect(oneOf(["a", "b"], "c")).toBe(false);
  });
});

describe("FilterLink", () => {
  function DomainFilter() {
    return <FilterLink term="domain" value="github.com" />;
  }
  function DeviceFilter() {
    return <FilterLink term="device" value="Work laptop" />;
  }

  test("adds the value to the search", async () => {
    const { router } = await renderRoute(DomainFilter, {
      path: "/history",
      url: "/history?range=7d",
    });
    await userEvent.setup().click(screen.getByRole("button", { name: "github.com" }));
    await waitFor(() =>
      expect(router.state.location.search).toEqual({ range: "7d", q: "domain:github.com" }),
    );
  });

  test("ORs with other values of the same key and quotes names", async () => {
    const { router } = await renderRoute(DeviceFilter, {
      path: "/history",
      url: `/history?q=${encodeURIComponent("react device:phone")}`,
    });
    await userEvent.setup().click(screen.getByRole("button", { name: "Work laptop" }));
    await waitFor(() =>
      expect(router.state.location.search).toEqual({
        q: 'react device:phone device:"Work laptop"',
      }),
    );
  });

  test("a value already in the search isn't added twice, whatever its case", async () => {
    const { router } = await renderRoute(DomainFilter, {
      path: "/history",
      url: `/history?q=${encodeURIComponent("site:GitHub.com")}`,
    });
    await userEvent.setup().click(screen.getByRole("button", { name: "github.com" }));
    await waitFor(() => expect(router.state.location.search).toEqual({ q: "site:GitHub.com" }));
  });
});

describe("timeRange", () => {
  const format = createFormatter(
    { ...DEFAULT_DISPLAY, timeZone: "UTC", regionFormat: "en-US" },
    "en",
    [],
  );
  test("names the day once, or both days when the group spans midnight", () => {
    expect(timeRange(T0, T0 + 30 * 60_000, format, true)).toBe("Dec 7, 2026 09:30 AM – 10:00 AM");
    expect(timeRange(T0, T0 + 24 * 3_600_000, format, true)).toBe(
      "Dec 7, 2026 09:30 AM – Dec 8, 2026 09:30 AM",
    );
  });

  test("leaves the day out inside a date section, and collapses a single moment", () => {
    expect(timeRange(T0, T0 + 30 * 60_000, format, false)).toBe("09:30 AM – 10:00 AM");
    expect(timeRange(T0, T0, format, false)).toBe("09:30 AM");
  });
});

describe("ExpandButton", () => {
  const group = {
    key: "hosts:1",
    host: "github.com",
    visits: [visit({ id: 1 }), visit({ id: 2, startedAt: T0 + 60_000 })],
  };

  test("names the group, says whether it is open and controls the visits' rows", async () => {
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <ExpandButton
          group={group}
          expanded={open}
          controls="visit-row-1 visit-row-2"
          onToggle={() => setOpen(!open)}
        />
      );
    }
    renderWithProviders(<Harness />);
    const user = userEvent.setup();
    const show = screen.getByRole("button", {
      name: "Show the 2 visits to github.com, Dec 7, 2026 09:30 AM – 09:31 AM",
    });
    expect(show.getAttribute("aria-expanded")).toBe("false");
    expect(show.getAttribute("aria-controls")).toBeNull();
    await user.click(show);
    const hide = screen.getByRole("button", { name: /^Hide the 2 visits to github.com/ });
    expect(hide.getAttribute("aria-expanded")).toBe("true");
    expect(hide.getAttribute("aria-controls")).toBe("visit-row-1 visit-row-2");
  });
});

describe("DetailsButton", () => {
  test("opens the visit's details through the URL", async () => {
    function Details() {
      return <DetailsButton id={42} title="oven-sh/bun" />;
    }
    const { router } = await renderRoute(Details, { path: "/history", url: "/history?q=bun" });
    await userEvent.setup().click(screen.getByRole("button", { name: "Details: oven-sh/bun" }));
    await waitFor(() => expect(router.state.location.search).toEqual({ q: "bun", visit: 42 }));
  });
});
