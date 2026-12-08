/** Visits of one profile that started close together, drawn as one block when single visits are too thin to see. */
type VisitGroup = {
  profileId: number;
  start: number;
  /** Start of the last visit: open-tab time would let one long-open tab swallow the whole range. */
  end: number;
  count: number;
  domain: string;
};

/** A run of time steps of one profile in which the same activity state took up the most time. */
type ActivitySegment = {
  profileId: number;
  start: number;
  end: number;
  state: string;
  /** Time per state within the segment, longest first. */
  states: { state: string; ms: number }[];
};

type GroupableVisit = { start: number; profileId: number; domain: string };
type SegmentableInterval = { start: number; end: number; state: string; profileId: number };

function byProfile<T extends { profileId: number }>(items: readonly T[]) {
  const groups = new Map<number, T[]>();
  for (const item of items) {
    const list = groups.get(item.profileId);
    if (list) list.push(item);
    else groups.set(item.profileId, [item]);
  }
  return groups;
}

function mostFrequent(values: readonly string[]): string {
  const counts = new Map<string, number>();
  let best = "";
  let bestCount = 0;
  for (const value of values) {
    const count = (counts.get(value) ?? 0) + 1;
    counts.set(value, count);
    if (count > bestCount) {
      best = value;
      bestCount = count;
    }
  }
  return best;
}

/** Chains visits whose start is at most `step` after the previous one's; input must be sorted by start. */
export function groupVisits(visits: readonly GroupableVisit[], step: number): VisitGroup[] {
  const groups: VisitGroup[] = [];
  for (const [profileId, list] of byProfile(visits)) {
    let members: GroupableVisit[] = [];
    const flush = () => {
      const first = members[0];
      const last = members.at(-1);
      if (first && last) {
        groups.push({
          profileId,
          start: first.start,
          end: last.start,
          count: members.length,
          domain: mostFrequent(members.map((m) => m.domain)),
        });
      }
    };
    for (const visit of list) {
      const last = members.at(-1);
      if (last && visit.start - last.start > step) {
        flush();
        members = [];
      }
      members.push(visit);
    }
    flush();
  }
  return groups.sort((a, b) => a.start - b.start);
}

type Step = { first: number; last: number; ms: Map<string, number> };

function dominant(ms: ReadonlyMap<string, number>) {
  return [...ms]
    .map(([state, value]) => ({ state, ms: value }))
    .sort((a, b) => b.ms - a.ms || a.state.localeCompare(b.state));
}

/** Steps of [from, to) take their longest state; equal neighbours join, trimmed to the activity inside. */
export function activitySegments(
  intervals: readonly SegmentableInterval[],
  from: number,
  to: number,
  step: number,
): ActivitySegment[] {
  const segments: ActivitySegment[] = [];
  for (const [profileId, list] of byProfile(intervals)) {
    const steps = new Map<number, Step>();
    for (const interval of list) {
      const start = Math.max(interval.start, from);
      const end = Math.min(interval.end, to);
      for (let k = Math.floor((start - from) / step); from + k * step < end; k++) {
        const overlap = Math.min(end, from + (k + 1) * step) - Math.max(start, from + k * step);
        if (overlap <= 0) continue;
        const s = steps.get(k) ?? { first: start, last: end, ms: new Map<string, number>() };
        s.first = Math.min(s.first, start);
        s.last = Math.max(s.last, end);
        s.ms.set(interval.state, (s.ms.get(interval.state) ?? 0) + overlap);
        steps.set(k, s);
      }
    }
    let current: {
      start: number;
      end: number;
      state: string;
      k: number;
      ms: Map<string, number>;
    } | null = null;
    const flush = () => {
      if (!current) return;
      const { start, end, state, ms } = current;
      segments.push({ profileId, start, end, state, states: dominant(ms) });
    };
    for (const [k, s] of [...steps].sort((a, b) => a[0] - b[0])) {
      const state = dominant(s.ms)[0]?.state;
      if (state === undefined) continue;
      const stepStart = Math.max(from + k * step, s.first);
      const stepEnd = Math.min(from + (k + 1) * step, s.last);
      if (current && current.k === k - 1 && current.state === state) {
        current.k = k;
        current.end = stepEnd;
        for (const [st, ms] of s.ms) current.ms.set(st, (current.ms.get(st) ?? 0) + ms);
        continue;
      }
      flush();
      current = { start: stepStart, end: stepEnd, state, k, ms: new Map(s.ms) };
    }
    flush();
  }
  return segments.sort((a, b) => a.start - b.start);
}
