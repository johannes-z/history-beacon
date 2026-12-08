import { describe, expect, mock, spyOn, test } from "bun:test";
import { installDom } from "../../testing/dom.ts";
import type { VisitDetail } from "../../testing/fixtures.ts";

installDom();
const { screen, waitFor, within } = await import("@testing-library/react/pure");
const { userEvent } = await import("@testing-library/user-event");
const { apiError, json, mockFetch } = await import("../../testing/fetch.ts");
const { T0, visit } = await import("../../testing/fixtures.ts");
const { renderRoute } = await import("../../testing/render.tsx");
const { VisitDetailDialog } = await import("./VisitDetail.tsx");

const detail = (patch: Partial<VisitDetail> = {}): VisitDetail => ({
  visit: visit({ id: 7, qualifiers: ["from_address_bar"] }),
  titles: [],
  intervals: [],
  openerVisitId: null,
  ...patch,
});

async function renderDetail(body: VisitDetail | Response, onClose = mock(() => {})) {
  mockFetch({ "GET /api/v1/visits/7": () => (body instanceof Response ? body : json(body)) });
  function Dialog() {
    return <VisitDetailDialog id={7} onClose={onClose} />;
  }
  const view = await renderRoute(Dialog, { path: "/history", url: "/history?visit=7" });
  return { ...view, user: userEvent.setup(), onClose };
}

/** The value next to a field label in the details list. */
function field(label: string) {
  const term = screen.getByText(label, { selector: "dt span" }).closest("dt");
  return term?.nextElementSibling?.textContent;
}

/** The loading skeleton shows the same labels, so wait for a value. */
async function loaded() {
  await waitFor(() => expect(field("Started")).toMatch(/\d/));
}

describe("VisitDetailDialog", () => {
  test("shows when, how long, where and how the visit happened", async () => {
    await renderDetail(detail());
    expect(await screen.findByText("Visit details")).toBeDefined();
    await loaded();
    expect(field("Started")).toBe("Dec 7, 2026 09:30 AM");
    expect(field("Ended")).toBe("Dec 7, 2026 09:31 AM");
    expect(field("Open time")).toBe("1m");
    expect(field("Foreground time")).toBe("1m");
    expect(field("Active time")).toBe("45s");
    expect(field("Device")).toBe("Work laptop · Default (Chrome)");
    expect(field("Source")).toBe("Live");
    expect(field("Type")).toBe("Link, from_address_bar");
    expect(field("End reason")).toBe("Navigated away");
  });

  test("web pages are linked safely, in a new tab", async () => {
    await renderDetail(detail());
    const title = await screen.findByRole("link", { name: "oven-sh/bun" });
    const open = screen.getByRole("link", { name: "Open page" });
    for (const link of [title, open]) {
      expect(link.getAttribute("href")).toBe("https://github.com/oven-sh/bun");
      expect(link.getAttribute("target")).toBe("_blank");
      expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    }
  });

  test("a non-web URL is never a link", async () => {
    await renderDetail(detail({ visit: visit({ id: 7, url: "javascript:alert(1)", title: "" }) }));
    await loaded();
    expect(screen.queryByRole("link", { name: /alert|Open page/ })).toBeNull();
    expect(screen.getAllByText("javascript:alert(1)").length).toBe(2);
  });

  test("synced visits without measurements show dashes and no end", async () => {
    await renderDetail(
      detail({
        visit: visit({
          id: 7,
          endedAt: null,
          durationMs: null,
          foregroundMs: null,
          activeMs: null,
          source: "synced",
          endReason: null,
          sessionId: null,
          deviceName: "Other synced devices",
          profileName: "Chrome Sync",
        }),
      }),
    );
    await loaded();
    expect(field("Ended")).toBe("No end recorded");
    expect(field("Open time")).toBe("—");
    expect(field("Foreground time")).toBe("—");
    expect(field("Active time")).toBe("—");
    expect(field("Source")).toBe("Synced");
    expect(screen.queryByText("End reason")).toBeNull();
  });

  test("unknown server values are shown as they are", async () => {
    await renderDetail(
      detail({ visit: visit({ id: 7, source: "teleport", endReason: "vanished" }) }),
    );
    await loaded();
    expect(field("Source")).toBe("teleport");
    expect(field("End reason")).toBe("vanished");
  });

  test("lists title changes and activity intervals", async () => {
    await renderDetail(
      detail({
        titles: [
          { title: "Loading…", observedAt: T0 },
          { title: "oven-sh/bun", observedAt: T0 + 5_000 },
        ],
        intervals: [
          { start: T0, end: T0 + 30_000, state: "active" },
          { start: T0 + 30_000, end: T0 + 90_000, state: "idle" },
        ],
      }),
    );
    const titles = within(
      (await screen.findByText("Title changes")).closest("section") ?? document.body,
    );
    expect(titles.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "09:30 AM Loading…",
      "09:30 AM oven-sh/bun",
    ]);
    const activity = within(screen.getByText("Activity").closest("section") ?? document.body);
    expect(activity.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Active: 09:30 AM – 09:30 AM (30s)",
      "Idle: 09:30 AM – 09:31 AM (1m)",
    ]);
  });

  test("a single title isn't listed as a change", async () => {
    await renderDetail(detail({ titles: [{ title: "oven-sh/bun", observedAt: T0 }] }));
    await loaded();
    expect(screen.queryByText("Title changes")).toBeNull();
  });

  test("the opener opens in the same dialog through the URL", async () => {
    const { user, router } = await renderDetail(detail({ openerVisitId: 3 }));
    await user.click(await screen.findByRole("button", { name: "Visit #3" }));
    await waitFor(() => expect(router.state.location.search).toEqual({ visit: 3 }));
  });

  test("copies the URL and confirms it", async () => {
    const write = spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    const { user } = await renderDetail(detail());
    await user.click(await screen.findByRole("button", { name: "Copy URL" }));
    expect(await screen.findByText("URL copied.")).toBeDefined();
    expect(write).toHaveBeenCalledWith("https://github.com/oven-sh/bun");
    write.mockRestore();
  });

  test("a refused copy is reported", async () => {
    const error = Object.assign(new Error("denied"), { name: "NotAllowedError" });
    const write = spyOn(navigator.clipboard, "writeText").mockRejectedValue(error);
    const { user } = await renderDetail(detail());
    await user.click(await screen.findByRole("button", { name: "Copy URL" }));
    expect(await screen.findByText("Couldn't copy the URL (NotAllowedError).")).toBeDefined();
    write.mockRestore();
  });

  test("a deleted visit says so", async () => {
    await renderDetail(apiError(404, "not_found"));
    expect(await screen.findByText("This visit no longer exists.")).toBeDefined();
  });

  test("other errors leave the reporting to the page and only say the visit is unavailable", async () => {
    await renderDetail(apiError(500, "db_busy"));
    expect(await screen.findByText("This visit isn't available right now.")).toBeDefined();
    expect(screen.queryByText(/db_busy/)).toBeNull();
  });

  test("closing calls back so the page can drop the id from the URL", async () => {
    const { user, onClose } = await renderDetail(detail());
    await user.click(await screen.findByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
