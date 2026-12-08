import { afterEach, describe, expect, test } from "bun:test";
import { useState } from "react";
import { installDom } from "../testing/dom.ts";

installDom();
const { cleanup, render, screen } = await import("@testing-library/react/pure");
const { userEvent } = await import("@testing-library/user-event");
const { Segmented } = await import("./Segmented.tsx");

const OPTIONS = [
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
] as const;

function Granularity() {
  const [value, setValue] = useState<(typeof OPTIONS)[number]["value"]>("day");
  return <Segmented aria-label="Granularity" value={value} options={OPTIONS} onChange={setValue} />;
}

function checked() {
  return screen
    .getAllByRole("radio")
    .filter((r) => r.getAttribute("aria-checked") === "true")
    .map((r) => r.textContent);
}

afterEach(cleanup);

describe("Segmented", () => {
  test("is a named radio group with the value checked and only it tabbable", () => {
    render(<Granularity />);
    expect(screen.getByRole("radiogroup", { name: "Granularity" })).toBeDefined();
    expect(checked()).toEqual(["Day"]);
    expect(screen.getByRole("radio", { name: "Day" }).tabIndex).toBe(0);
    expect(screen.getByRole("radio", { name: "Week" }).tabIndex).toBe(-1);
  });

  test("a click picks an option", async () => {
    render(<Granularity />);
    await userEvent.setup().click(screen.getByRole("radio", { name: "Month" }));
    expect(checked()).toEqual(["Month"]);
  });

  test("arrow keys move the choice and the focus, wrapping around", async () => {
    render(<Granularity />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("radio", { name: "Day" }));
    await user.keyboard("{ArrowRight}");
    expect(checked()).toEqual(["Week"]);
    expect(document.activeElement?.textContent).toBe("Week");
    await user.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(checked()).toEqual(["Month"]);
    expect(document.activeElement?.textContent).toBe("Month");
  });
});
