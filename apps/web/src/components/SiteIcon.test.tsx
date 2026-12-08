import { describe, expect, test } from "bun:test";
import { installDom } from "../testing/dom.ts";

installDom();
const { fireEvent, screen } = await import("@testing-library/react/pure");
const { renderWithProviders } = await import("../testing/render.tsx");
const { SiteIcon } = await import("./SiteIcon.tsx");

describe("SiteIcon", () => {
  const icon = () => document.querySelector("img");

  test("shows the favicon without sending a referrer", () => {
    renderWithProviders(<SiteIcon host="github.com" src="https://github.com/favicon.ico" />);
    expect(icon()?.getAttribute("src")).toBe("https://github.com/favicon.ico");
    expect(icon()?.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(icon()?.getAttribute("alt")).toBe("");
  });

  test("shows an inline icon at the requested size", () => {
    const src = "data:image/png;base64,iVBORw0KGgo=";
    renderWithProviders(<SiteIcon host="github.com" src={src} size={40} />);
    expect(icon()?.getAttribute("src")).toBe(src);
    expect(icon()?.getAttribute("width")).toBe("40");
  });

  test("falls back to the site's initial when the favicon fails to load", () => {
    renderWithProviders(<SiteIcon host="www.github.com" src="https://github.com/missing.ico" />);
    const img = icon();
    if (!img) throw new Error("no favicon");
    fireEvent.error(img);
    expect(icon()).toBeNull();
    expect(screen.getByText("G")).toBeDefined();
  });

  test.each([null, "chrome://favicon/https://github.com/", "javascript:alert(1)"])(
    "%s shows the initial and loads nothing",
    (src) => {
      renderWithProviders(<SiteIcon host="github.com" src={src} />);
      expect(icon()).toBeNull();
      expect(screen.getByText("G")).toBeDefined();
    },
  );
});
