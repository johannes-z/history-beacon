import type { Page } from "playwright";

/**
 * Geometry problems a screenshot reviewer would otherwise have to spot by eye: anything that
 * scrolls the document, sticks out of the viewport, overlaps another control or is cut off.
 */
export function layoutProblems(
  page: Page,
  opts: { fills: boolean; documentScrolls: boolean },
): Promise<string[]> {
  return page.evaluate(({ fills, documentScrolls }) => {
    const found: string[] = [];
    const doc = document.documentElement;
    const vw = window.innerWidth;
    const describe = (el: Element) => {
      const label =
        el.getAttribute("aria-label") ??
        el.textContent?.trim().replace(/\s+/g, " ").slice(0, 50) ??
        "";
      return `<${el.tagName.toLowerCase()}> "${label}"`;
    };
    const visible = (el: Element) => {
      const style = getComputedStyle(el);
      const box = el.getBoundingClientRect();
      return (
        box.width > 0 &&
        box.height > 0 &&
        style.visibility !== "hidden" &&
        style.display !== "none" &&
        Number(style.opacity) > 0
      );
    };
    const scrollsX = (el: Element) => /(auto|scroll)/.test(getComputedStyle(el).overflowX);
    const clipsX = (el: Element) =>
      /(auto|scroll|hidden|clip)/.test(getComputedStyle(el).overflowX);

    // App-shell pages fill the viewport and scroll inside <main>; only plain documents scroll.
    if (!documentScrolls && doc.scrollHeight > window.innerHeight)
      found.push("document scrolls vertically");
    if (doc.scrollWidth > vw) found.push("document scrolls horizontally");
    const main = document.querySelector("main");
    if (main && main.scrollWidth > main.clientWidth) found.push("main scrolls horizontally");
    if (fills && main && main.scrollHeight > main.clientHeight)
      found.push("main scrolls although the page scrolls its own list");
    for (const table of document.querySelectorAll('[role="table"], table')) {
      const box = table.parentElement;
      if (box && box.scrollWidth > box.clientWidth && vw > 768)
        found.push(`table scrolls horizontally: ${table.getAttribute("aria-label") ?? ""}`);
    }

    // A table scrolls sideways in one container at most: header and rows scrolling apart drift out of line.
    for (const table of document.querySelectorAll('[role="table"], table')) {
      const card = table.closest(".fui-Card") ?? table.parentElement;
      const scrollers = [card, ...(card?.querySelectorAll("*") ?? [])].filter(
        (el): el is Element => el !== null && scrollsX(el) && el.scrollWidth > el.clientWidth + 1,
      );
      if (scrollers.length > 1)
        found.push(
          `table has ${scrollers.length} horizontal scrollers: ${table.getAttribute("aria-label") ?? ""}`,
        );
    }
    // Column headers name their column in full.
    for (const header of document.querySelectorAll('[role="columnheader"], th')) {
      for (const el of [header, ...header.querySelectorAll("*")]) {
        if (
          getComputedStyle(el).textOverflow === "ellipsis" &&
          el.scrollWidth > el.clientWidth + 1
        ) {
          found.push(`column header cut off: ${describe(header)}`);
          break;
        }
      }
    }

    // Virtualized history table: header cells and the first row's cells share their columns.
    const header = document.querySelector('[role="rowgroup"] [role="row"]');
    const row = document.querySelectorAll('[role="rowgroup"]')[1]?.querySelector('[role="row"]');
    if (header && row) {
      const lefts = (r: Element) =>
        [...r.children].map((c) => Math.round(c.getBoundingClientRect().left));
      const a = lefts(header);
      const b = lefts(row);
      if (a.length === b.length && a.some((x, i) => Math.abs(x - (b[i] ?? x)) > 1))
        found.push(`table columns misaligned: header ${a.join(",")} vs row ${b.join(",")}`);
    }
    // Div-based tables clip overflowing rows instead of scrolling, hiding the last columns.
    for (const table of document.querySelectorAll('div[role="table"]')) {
      const right = table.getBoundingClientRect().right;
      const last = table.querySelector('[role="row"] > :last-child');
      if (last && last.getBoundingClientRect().right > right + 1)
        found.push(`row wider than its table: ${table.getAttribute("aria-label") ?? ""}`);
    }

    // Content wider than its table cell spills into the next column or is clipped.
    for (const cell of document.querySelectorAll('td, th, [role="cell"], [role="gridcell"]')) {
      const right = cell.getBoundingClientRect().right;
      for (const child of cell.querySelectorAll("*")) {
        const box = child.getBoundingClientRect();
        if (box.width === 0 || box.right <= right + 1) continue;
        // Truncated on purpose: an ancestor inside the cell (or the cell itself) clips with an ellipsis.
        let truncated = false;
        for (let p = child.parentElement; p && p !== cell.parentElement; p = p.parentElement)
          if (clipsX(p)) truncated = true;
        if (!truncated) {
          found.push(`content overflows its table cell: ${describe(child)}`);
          break;
        }
      }
    }

    // Content past the viewport's right edge that no ancestor scrolls or clips: drawn off-screen.
    const all = [...document.body.querySelectorAll("*")].filter(visible);
    for (const el of all) {
      if (el.getBoundingClientRect().right <= vw + 1) continue;
      let contained = false;
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement)
        if (clipsX(p)) contained = true;
      if (!contained) found.push(`beyond the right edge: ${describe(el)}`);
    }

    // Text cut off by its own box without an ellipsis.
    for (const el of all) {
      const style = getComputedStyle(el);
      const ownText = [...el.childNodes].some(
        (n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? "").trim() !== "",
      );
      // Screen-reader-only text is clipped to 1px on purpose.
      const srOnly = style.clipPath !== "none" || el.clientWidth <= 1;
      if (!ownText || srOnly || !clipsX(el) || style.textOverflow === "ellipsis") continue;
      if (el.scrollWidth > el.clientWidth + 1 && !scrollsX(el))
        found.push(`text cut off: ${describe(el)}`);
    }

    // An icon labelled by text beside it sits centred on those lines, not on the text baseline.
    for (const icon of document.body.querySelectorAll("svg")) {
      const box = icon.getBoundingClientRect();
      // Charts and QR codes are pictures, not icons.
      if (box.height > 32 || !visible(icon)) continue;
      let label = icon.parentElement;
      for (let i = 0; i < 3 && label && !label.textContent?.trim(); i++)
        label = label.parentElement;
      if (!label) continue;
      // Text lines right beside the icon; it may centre on one of them or on the whole block.
      const lines: { top: number; bottom: number }[] = [];
      const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent?.trim() || node.parentElement?.closest("svg")) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const line of range.getClientRects()) {
          const gap = Math.max(line.left - box.right + 1, box.left - line.right + 1);
          const near = Math.abs(line.top + line.bottom - box.top - box.bottom) / 2 <= 32;
          if (gap >= 0 && gap <= 12 && near) lines.push(line);
        }
      }
      if (lines.length === 0) continue;
      const block = {
        top: Math.min(...lines.map((l) => l.top)),
        bottom: Math.max(...lines.map((l) => l.bottom)),
      };
      const offsets = [...lines, block].map((l) => (box.top + box.bottom - l.top - l.bottom) / 2);
      const offset = offsets.reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a));
      if (Math.abs(offset) > 2)
        found.push(`icon ${Math.round(offset)}px off its text: ${describe(label)}`);
    }

    // Controls that overlap each other, e.g. a wrapped toolbar drawn on top of a heading.
    // Controls behind an open modal dialog are covered on purpose.
    // Any role can be modal: Fluent's overlay NavDrawer is a modal navigation.
    const modal = document.querySelector('[aria-modal="true"]');
    const controls = all.filter(
      (el) =>
        el.matches(
          'button, a[href], input:not([type="checkbox"]):not([type="radio"]), select, textarea, [role="combobox"], [role="tab"], [role="switch"]',
        ) &&
        (!modal || modal.contains(el)),
    );
    // Only the part a user can see counts: rows scrolled out of a list still have boxes under the toolbar.
    const shown = (el: Element) => {
      const r = el.getBoundingClientRect();
      let { left, top, right, bottom } = r;
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const style = getComputedStyle(p);
        if (!/(auto|scroll|hidden|clip)/.test(style.overflowX + style.overflowY)) continue;
        const c = p.getBoundingClientRect();
        left = Math.max(left, c.left);
        top = Math.max(top, c.top);
        right = Math.min(right, c.right);
        bottom = Math.min(bottom, c.bottom);
      }
      return { left, top, right, bottom };
    };
    const boxes = controls.map(shown);
    for (let i = 0; i < controls.length; i++) {
      const a = controls[i];
      const ra = boxes[i];
      if (!a || !ra) continue;
      for (let j = i + 1; j < controls.length; j++) {
        const b = controls[j];
        const rb = boxes[j];
        if (!b || !rb || a.contains(b) || b.contains(a)) continue;
        const x = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
        const y = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
        if (x > 2 && y > 2) found.push(`overlapping controls: ${describe(a)} and ${describe(b)}`);
      }
    }
    return [...new Set(found)];
  }, opts);
}

/**
 * Lets the page grow to its full content height so one full-page screenshot shows everything
 * <main> would scroll through. Returns false when there was nothing to unroll.
 */
export function unrollScrolling(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const scroller = [...document.querySelectorAll<HTMLElement>("body *")].find(
      (el) =>
        el.scrollHeight > el.clientHeight + 1 &&
        /(auto|scroll)/.test(getComputedStyle(el).overflowY) &&
        el.clientHeight > window.innerHeight / 2,
    );
    if (!scroller) return false;
    for (let el: HTMLElement | null = scroller; el && el !== document.body; el = el.parentElement) {
      el.style.overflow = "visible";
      el.style.height = "auto";
      el.style.maxHeight = "none";
    }
    return true;
  });
}
