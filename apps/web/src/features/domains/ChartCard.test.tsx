import { describe, expect, mock, test } from "bun:test";
import { fakeHeights, installDom } from "../../testing/dom.ts";

installDom();
fakeHeights({ clientHeight: 320, offsetHeight: 35 });
const { screen } = await import("@testing-library/react/pure");
const { userEvent } = await import("@testing-library/user-event");
const { renderWithProviders } = await import("../../testing/render.tsx");
const { BarChartCard } = await import("./ChartCard.tsx");

describe("BarChartCard", () => {
  test("in the table view a selectable bar's label opens it", async () => {
    const onSelect = mock(() => {});
    renderWithProviders(
      <BarChartCard
        title="Visits by hour"
        categoryLabel="Hour"
        valueLabel="Visits"
        formatTick={String}
        data={[
          { label: "2 PM", value: 3, valueText: "3", calloutText: "3 visits", onSelect },
          { label: "3 PM", value: 1, valueText: "1", calloutText: "1 visit" },
        ]}
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Show table" }));
    expect(screen.queryByRole("button", { name: "3 PM" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "2 PM" }));
    expect(onSelect).toHaveBeenCalledTimes(1);
  });
});
