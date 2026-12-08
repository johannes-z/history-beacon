import { describe, expect, test } from "bun:test";
import type { api } from "../../app/api.ts";
import { fakeHeights, installDom } from "../../testing/dom.ts";
import type { RecordedRequest } from "../../testing/fetch.ts";

installDom();
fakeHeights({ clientHeight: 400, offsetHeight: 44 });
const { screen, waitFor, within } = await import("@testing-library/react/pure");
const { userEvent } = await import("@testing-library/user-event");
const { Toaster } = await import("@fluentui/react-components");
const { apiError, json, mockFetch } = await import("../../testing/fetch.ts");
const { renderWithProviders } = await import("../../testing/render.tsx");
const { CategoriesSection } = await import("./CategoriesSection.tsx");
const { TOASTER_ID } = await import("./ui.tsx");

type Categories = NonNullable<Awaited<ReturnType<typeof api.categories.get>>["data"]>;
type Handlers = Parameters<typeof mockFetch>[0];

const data: Categories = {
  categories: [
    { id: 1, name: "Dev", color: "#0f6cbd", domains: 1 },
    { id: 2, name: "News", color: "#123456", domains: 3 },
  ],
  rules: [
    { id: 7, categoryId: 2, kind: "suffix", value: "news.example", priority: 5 },
    { id: 8, categoryId: 99, kind: "regex", value: ".*", priority: 0 },
  ],
};

function renderCategories(handlers: Handlers = {}, initial: Categories = data) {
  const requests = mockFetch({ "GET /api/v1/categories": () => json(initial), ...handlers });
  renderWithProviders(
    <>
      <Toaster toasterId={TOASTER_ID} />
      <CategoriesSection />
    </>,
  );
  return { requests, user: userEvent.setup({ delay: null }) };
}

const sent = (requests: RecordedRequest[], method: string, path: string) =>
  requests.filter((r) => r.method === method && r.url.pathname === path).map((r) => r.body);

const rows = (table: string) =>
  within(screen.getByRole("table", { name: table }))
    .getAllByRole("row")
    .slice(1)
    .map((row) =>
      within(row)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    );

const dialog = () => within(screen.getByRole("dialog"));

describe("CategoriesSection", () => {
  test("lists categories with their domain counts and rules with readable labels", async () => {
    renderCategories();
    await screen.findByRole("table", { name: "Categories" });
    expect(rows("Categories")).toEqual([
      [" Dev", "1 domain", "EditDelete"],
      [" News", "3 domains", "EditDelete"],
    ]);
    expect(rows("Category rules")).toEqual([
      ["News", "Domain suffix", "news.example", "5", "Delete"],
      ["#99", "regex", ".*", "0", "Delete"],
    ]);
  });

  test("a long rule list renders only the rows in view, each with its position", async () => {
    const rules = Array.from({ length: 300 }, (_, i) => ({
      id: i + 1,
      categoryId: 1,
      kind: "domain",
      value: `site-${i + 1}.example`,
      priority: 0,
    }));
    renderCategories({}, { ...data, rules });
    const table = await screen.findByRole("table", { name: "Category rules" });
    expect(table.getAttribute("aria-rowcount")).toBe("301");
    const shown = within(table).getAllByRole("row");
    expect(shown.length).toBeLessThan(50);
    expect(shown[1]?.getAttribute("aria-rowindex")).toBe("2");
    expect(within(table).getByText("site-1.example")).toBeDefined();
    expect(within(table).queryByText("site-300.example")).toBeNull();
  });

  test("empty lists say so, and rules need a category first", async () => {
    renderCategories({}, { categories: [], rules: [] });
    expect(await screen.findByText("No categories yet.")).toBeDefined();
    expect(screen.getByText("No rules yet.")).toBeDefined();
    expect(screen.getByText("Add a category first.")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Add rule" })).toBeNull();
  });

  test("adds a category with a trimmed name and the chosen color", async () => {
    const { requests, user } = renderCategories({
      "POST /api/v1/categories": () => json({ id: 3 }),
    });
    await user.click(await screen.findByRole("button", { name: "Add category" }));
    const save = dialog().getByRole("button", { name: "Save" });
    expect(save.hasAttribute("disabled")).toBe(true);
    await user.type(dialog().getByRole("textbox", { name: "Name" }), "   ");
    expect(save.hasAttribute("disabled")).toBe(true);
    await user.type(dialog().getByRole("textbox", { name: "Name" }), "Shopping  ");
    expect(dialog().getByRole("combobox", { name: "Color" }).textContent).toContain("Blue");
    await user.click(dialog().getByRole("combobox", { name: "Color" }));
    await user.click(await screen.findByRole("option", { name: "Green" }));
    await user.click(save);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(requests, "POST", "/api/v1/categories")).toEqual([
      { name: "Shopping", color: "#107c10" },
    ]);
    expect(await screen.findByText("Category added")).toBeDefined();
    await waitFor(() => expect(sent(requests, "GET", "/api/v1/categories").length).toBe(2));
  });

  test("a rejected name keeps the dialog open with the reason", async () => {
    const { user } = renderCategories({
      "POST /api/v1/categories": () => apiError(409, "name_taken"),
    });
    await user.click(await screen.findByRole("button", { name: "Add category" }));
    await user.type(dialog().getByRole("textbox", { name: "Name" }), "Dev");
    await user.click(dialog().getByRole("button", { name: "Save" }));
    expect(await dialog().findByText("Another device already has this name.")).toBeDefined();
  });

  test("edits a category, keeping a custom color that isn't in the palette", async () => {
    const { requests, user } = renderCategories({
      "PUT /api/v1/categories/2": () => json({ ok: true }),
    });
    await screen.findByRole("table", { name: "Categories" });
    const news = screen.getAllByRole("row")[2];
    if (!news) throw new Error("No News row");
    await user.click(within(news).getByRole("button", { name: "Edit" }));
    expect(dialog().getByText("Edit category")).toBeDefined();
    const name = dialog().getByRole("textbox", { name: "Name" });
    expect(name.getAttribute("value")).toBe("News");
    expect(dialog().getByRole("combobox", { name: "Color" }).textContent).toContain("#123456");
    await user.clear(name);
    await user.type(name, "World news");
    await user.click(dialog().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(requests, "PUT", "/api/v1/categories/2")).toEqual([
      { name: "World news", color: "#123456" },
    ]);
    expect(await screen.findByText("Saved")).toBeDefined();
  });

  test("deleting a category asks first and names it", async () => {
    const { requests, user } = renderCategories({
      "DELETE /api/v1/categories/1": () => json({ ok: true }),
    });
    await screen.findByRole("table", { name: "Categories" });
    const dev = screen.getAllByRole("row")[1];
    if (!dev) throw new Error("No Dev row");
    await user.click(within(dev).getByRole("button", { name: "Delete" }));
    expect(dialog().getByText("Delete Dev?")).toBeDefined();
    await user.click(dialog().getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(requests, "DELETE", "/api/v1/categories/1")).toEqual([]);

    await user.click(within(dev).getByRole("button", { name: "Delete" }));
    await user.click(dialog().getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(requests, "DELETE", "/api/v1/categories/1").length).toBe(1);
    expect(await screen.findByText("Category deleted")).toBeDefined();
  });

  test("adds a rule for the chosen category, kind and priority, then clears the value", async () => {
    const { requests, user } = renderCategories({
      "POST /api/v1/category-rules": () => json({ id: 9 }),
    });
    const category = await screen.findByRole("combobox", { name: "Category" });
    expect(category.textContent).toContain("Dev");
    await user.click(category);
    await user.click(await screen.findByRole("option", { name: "News" }));
    await user.click(screen.getByRole("combobox", { name: "Match" }));
    await user.click(await screen.findByRole("option", { name: "Pattern" }));
    const value = screen.getByRole("textbox", { name: "Value" });
    expect(value.getAttribute("placeholder")).toBe("*news*");
    await user.type(value, " *news* ");
    const priority = screen.getByRole("spinbutton", { name: "Priority" });
    await user.clear(priority);
    await user.type(priority, "-20");
    await user.click(screen.getByRole("button", { name: "Add rule" }));
    await waitFor(() => expect(value.getAttribute("value")).toBe(""));
    expect(sent(requests, "POST", "/api/v1/category-rules")).toEqual([
      { categoryId: 2, kind: "pattern", value: "*news*", priority: -20 },
    ]);
    expect(await screen.findByText("Rule added")).toBeDefined();
  });

  test.each(["1001", "-1001", "1.5", ""])("priority %p is rejected", async (input) => {
    const { user } = renderCategories();
    await user.type(await screen.findByRole("textbox", { name: "Value" }), "github.com");
    const priority = screen.getByRole("spinbutton", { name: "Priority" });
    await user.clear(priority);
    if (input) await user.type(priority, input);
    const add = screen.getByRole("button", { name: "Add rule" });
    if (input) {
      expect(screen.getByText("A whole number from −1000 to 1000.")).toBeDefined();
      expect(add.hasAttribute("disabled")).toBe(true);
    } else {
      // Number("") is 0, so an emptied field means the default priority.
      expect(add.hasAttribute("disabled")).toBe(false);
    }
  });

  test("a blank value can't be added", async () => {
    const { user } = renderCategories();
    await user.type(await screen.findByRole("textbox", { name: "Value" }), "   ");
    expect(screen.getByRole("button", { name: "Add rule" }).hasAttribute("disabled")).toBe(true);
  });

  test("removes a rule and reports a failed removal", async () => {
    const { requests, user } = renderCategories({
      "DELETE /api/v1/category-rules/7": () => json({ ok: true }),
      "DELETE /api/v1/category-rules/8": () => apiError(404, "not_found"),
    });
    await screen.findByRole("table", { name: "Category rules" });
    const table = within(screen.getByRole("table", { name: "Category rules" }));
    const [first, second] = table.getAllByRole("button", { name: "Delete" });
    if (!first || !second) throw new Error("Missing rule rows");
    await user.click(first);
    expect(await screen.findByText("Rule removed")).toBeDefined();
    await user.click(second);
    expect(await screen.findByText("It no longer exists. Reload the page.")).toBeDefined();
    expect(sent(requests, "DELETE", "/api/v1/category-rules/7").length).toBe(1);
  });
});
