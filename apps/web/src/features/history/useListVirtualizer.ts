import { useVirtualizer, type Virtualizer } from "@tanstack/react-virtual";
import { useEffect, useRef } from "react";
import type { ListItem } from "./listItems.ts";

const NEAR_END_ROWS = 10;

/** Asks for the next page by rendered range, not scroll events: collapsed groups can leave too few rows to scroll. */
export function useNearEnd(
  virtualizer: Virtualizer<HTMLDivElement, Element>,
  items: ListItem[],
  onNearEnd: () => void,
) {
  const lastRendered = virtualizer.getVirtualItems().at(-1)?.index ?? -1;
  const nearEnd = items.length > 0 && lastRendered >= items.length - NEAR_END_ROWS;
  // Rechecked per new list, not per length: a page that only extends a collapsed group adds no rows.
  useEffect(() => {
    if (nearEnd) onNearEnd();
  }, [nearEnd, items, onNearEnd]);
}

export function useListVirtualizer(
  items: ListItem[],
  sizes: Readonly<Record<ListItem["kind"], number>>,
  onNearEnd: () => void,
) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => sizes[items[i]?.kind ?? "visit"],
    getItemKey: (i) => items[i]?.key ?? i,
    overscan: 8,
  });
  useNearEnd(virtualizer, items, onNearEnd);
  return { scrollRef, virtualizer };
}
