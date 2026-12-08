import { describe, expect, test } from "bun:test";
import { useQuery } from "@tanstack/react-query";
import { installDom } from "../../testing/dom.ts";

installDom();
const { screen, waitFor } = await import("@testing-library/react/pure");
const { userEvent } = await import("@testing-library/user-event");
const { renderRoute } = await import("../../testing/render.tsx");
const { ApiError } = await import("../api.ts");
const { errorCode, PageError } = await import("./PageError.tsx");

describe("PageError", () => {
  test("several failed requests make one message, and one retry reloads them all", async () => {
    const calls = { a: 0, b: 0 };
    const failFirst = (key: "a" | "b") => async () => {
      if (++calls[key] === 1) throw new ApiError(503, key === "a" ? "db_busy" : "other", null);
      return `${key} loaded`;
    };
    function Page() {
      const a = useQuery({ queryKey: ["a"], queryFn: failFirst("a"), retry: false });
      const b = useQuery({ queryKey: ["b"], queryFn: failFirst("b"), retry: false });
      return (
        <>
          <PageError />
          <p>{a.data}</p>
          <p>{b.data}</p>
        </>
      );
    }
    await renderRoute(Page, { path: "/", url: "/" });
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Retry" })).toHaveLength(1));
    expect(screen.getByText("Some data couldn't be loaded (db_busy).")).toBeDefined();
    await userEvent.setup().click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("a loaded")).toBeDefined();
    expect(await screen.findByText("b loaded")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  test("the code names the server's reason, else the HTTP status", () => {
    expect(errorCode(new ApiError(500, "db_busy", null))).toBe("db_busy");
    expect(errorCode(new ApiError(502, "error", null))).toBe("HTTP 502");
    expect(errorCode(new TypeError("Failed to fetch"))).toBe("TypeError");
    expect(errorCode("boom")).toBe("error");
  });
});
