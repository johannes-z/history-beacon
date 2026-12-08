import { isoDay, type Formatter } from "@hb/shared/format";
import type { Translate } from "@hb/shared/i18n";
import type { historyMessages } from "./messages.ts";
import type { Group, Visit } from "./queries.ts";

/** Two or more consecutive visits to one host, shown as one expandable row. */
export type HostGroup = { key: string; host: string; visits: Visit[] };

type HostRun = { kind: "visit"; visit: Visit } | { kind: "hosts"; group: HostGroup };

export type ListItem =
  | { kind: "section"; key: string; label: string }
  | { kind: "hosts"; key: string; group: HostGroup; expanded: boolean }
  | { kind: "visit"; key: string; visit: Visit; nested: boolean };

type HistoryT = Translate<keyof typeof historyMessages.en>;

function sectionOf(visit: Visit, group: Exclude<Group, "none">, format: Formatter, t: HistoryT) {
  switch (group) {
    case "date":
      return { key: isoDay(visit.startedAt, format.timeZone), label: format.date(visit.startedAt) };
    case "session":
      return visit.sessionId === null
        ? { key: "none", label: t("group.noSession") }
        : { key: String(visit.sessionId), label: t("group.sessionId", { id: visit.sessionId }) };
    case "domain":
    case "device":
      return { key: visit.groupKey ?? "", label: visit.groupKey ?? "" };
  }
}

/** Groups consecutive visits to the same host (paths ignored); a visit without a same-host neighbour stays on its own. */
export function groupByHost(visits: readonly Visit[]): HostRun[] {
  const runs: Visit[][] = [];
  for (const visit of visits) {
    const last = runs.at(-1);
    if (last?.[0]?.host === visit.host) last.push(visit);
    else runs.push([visit]);
  }
  return runs.map(([first, ...rest]): HostRun => {
    if (!first) throw new Error("empty host run");
    if (rest.length === 0) return { kind: "visit", visit: first };
    // The first visit's id keeps the key stable while later pages extend the group.
    return {
      kind: "hosts",
      group: { key: `hosts:${first.id}`, host: first.host, visits: [first, ...rest] },
    };
  });
}

/** Rows: a header wherever the section changes (dates are contiguous only when sorted by time), host groups never crossing one. */
export function buildItems(
  visits: readonly Visit[],
  group: Group,
  format: Formatter,
  t: HistoryT,
  expanded: ReadonlySet<string>,
): ListItem[] {
  const sections: { label: string | null; visits: Visit[] }[] = [];
  let currentKey: string | null = null;
  for (const visit of visits) {
    const section = group === "none" ? null : sectionOf(visit, group, format, t);
    const last = sections.at(-1);
    if (last && (section === null || section.key === currentKey)) last.visits.push(visit);
    else sections.push({ label: section?.label ?? null, visits: [visit] });
    currentKey = section?.key ?? null;
  }

  const items: ListItem[] = [];
  for (const [i, section] of sections.entries()) {
    if (section.label !== null)
      items.push({ kind: "section", key: `section:${i}:${section.label}`, label: section.label });
    for (const run of groupByHost(section.visits)) {
      if (run.kind === "visit") {
        items.push({ kind: "visit", key: String(run.visit.id), visit: run.visit, nested: false });
        continue;
      }
      const open = expanded.has(run.group.key);
      items.push({ kind: "hosts", key: run.group.key, group: run.group, expanded: open });
      if (open)
        for (const visit of run.group.visits)
          items.push({ kind: "visit", key: String(visit.id), visit, nested: true });
    }
  }
  return items;
}

/** Sum of the known values; null when none is known. */
function sumKnown(values: readonly (number | null)[]): number | null {
  const known = values.filter((v) => v !== null);
  return known.length === 0 ? null : known.reduce((a, b) => a + b, 0);
}

/** What a host group's row shows: its time span, summed durations and the distinct values of the other columns. */
export function summarizeGroup(group: HostGroup) {
  const starts = group.visits.map((v) => v.startedAt);
  const distinct = <T>(pick: (v: Visit) => T) => [...new Set(group.visits.map(pick))];
  return {
    start: Math.min(...starts),
    end: Math.max(...starts),
    durationMs: sumKnown(group.visits.map((v) => v.durationMs)),
    activeMs: sumKnown(group.visits.map((v) => v.activeMs)),
    domains: distinct((v) => v.domain),
    devices: distinct((v) => v.deviceName),
    profiles: distinct((v) => v.profileName),
    sessions: distinct((v) => v.sessionId),
    transitions: distinct((v) => v.transition),
  };
}

export const groupIds = (group: HostGroup) => group.visits.map((v) => v.id);

export function displayTitle(visit: Pick<Visit, "title" | "url">): string {
  return visit.title || visit.url;
}

/** The URL as the deck shows it, without the scheme. */
export function displayUrl(url: string): string {
  return url.replace(/^https?:\/\//i, "");
}
