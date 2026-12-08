import { describe, expect, test } from "bun:test";
import { installDom } from "../testing/dom.ts";

installDom();
const { screen } = await import("@testing-library/react/pure");
const { renderRoute } = await import("../testing/render.tsx");
const { RouterButton } = await import("./RouterLink.ts");

describe("RouterButton", () => {
  test("is a real link, so it opens in a new tab and on middle-click", async () => {
    await renderRoute(
      () => (
        <RouterButton to="/history" search={{ q: "site:github.com" }}>
          Open
        </RouterButton>
      ),
      { path: "/", url: "/" },
    );
    const link = screen.getByRole("link", { name: "Open" });
    expect(link.tagName).toBe("A");
    expect(link.getAttribute("href")).toBe("/history?q=site%3Agithub.com");
  });
});
