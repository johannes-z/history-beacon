import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { installDom } from "../../testing/dom.ts";

installDom();
const { screen } = await import("@testing-library/react/pure");
const { renderRoute } = await import("../../testing/render.tsx");
const { useStatsFilter } = await import("./useStatsFilter.ts");

const NOW = Date.UTC(2026, 11, 7, 12, 34, 56);
const NOW_MINUTE = Date.UTC(2026, 11, 7, 12, 34);
const DAY = 86_400_000;

beforeEach(() => setSystemTime(NOW));
afterEach(() => setSystemTime());

function Probe() {
  const { query, bounded, historySearch } = useStatsFilter();
  return (
    <output>
      {JSON.stringify({
        query,
        bounded,
        drill: historySearch("site:bun.sh"),
        all: historySearch(""),
      })}
    </output>
  );
}

async function filterFor(url: string) {
  await renderRoute(Probe, { path: "/dashboard", url });
  return JSON.parse((await screen.findByRole("status")).textContent ?? "");
}

describe("useStatsFilter", () => {
  test("defaults to the last 30 days, rounded to the minute", async () => {
    expect(await filterFor("/dashboard")).toEqual({
      query: { from: NOW_MINUTE - 30 * DAY, to: NOW_MINUTE, tz: "UTC" },
      bounded: true,
      drill: { q: "site:bun.sh", range: "30d" },
      all: { range: "30d" },
    });
  });

  test("all time is unbounded and still ends now", async () => {
    expect(await filterFor("/dashboard?range=all&q=react")).toEqual({
      query: { q: "react", to: NOW_MINUTE, tz: "UTC" },
      bounded: false,
      drill: { q: "site:bun.sh", range: "all" },
      all: { range: "all" },
    });
  });

  test("a custom range drills into History with the same days", async () => {
    expect(await filterFor("/dashboard?range=custom&from=2026-11-01&to=2026-11-30")).toEqual({
      query: { from: Date.UTC(2026, 10, 1), to: Date.UTC(2026, 11, 1), tz: "UTC" },
      bounded: true,
      drill: { q: "site:bun.sh", range: "custom", from: "2026-11-01", to: "2026-11-30" },
      all: { range: "custom", from: "2026-11-01", to: "2026-11-30" },
    });
  });
});
