type TimelineVisit = {
  id: number;
  start: number;
  end: number | null;
  profileId: number;
  title: string;
  domain: string;
  source: string;
};
type Interval = {
  start: number;
  end: number;
  state: string;
  profileId: number;
  visitId: number | null;
};
type Gap = { start: number; end: number; cause: string; profileId: number };
type BrowserSession = { start: number; end: number | null; profileId: number };
type VisitGroup = { profileId: number; start: number; end: number; count: number; domain: string };
type ActivitySegment = {
  profileId: number;
  start: number;
  end: number;
  state: string;
  states: readonly { state: string; ms: number }[];
};

/** Every visit and interval (hour, day), or visits and activity grouped into steps (week, month). */
type TimelineData = {
  gaps: readonly Gap[];
  browserSessions: readonly BrowserSession[];
} & (
  | { detail: "visits"; visits: readonly TimelineVisit[]; intervals: readonly Interval[] }
  | {
      detail: "grouped";
      visitGroups: readonly VisitGroup[];
      activitySegments: readonly ActivitySegment[];
    }
);

type VisitItem = { kind: "visit"; start: number; end: number | null; visit: TimelineVisit };
type VisitGroupItem = Omit<VisitGroup, "profileId"> & { kind: "visitGroup" };
type ActivityItem =
  | {
      kind: "interval";
      start: number;
      end: number;
      state: string;
      visit: TimelineVisit | undefined;
    }
  | (Omit<ActivitySegment, "profileId"> & { kind: "segment" })
  | { kind: "gap"; start: number; end: number; cause: string };
export type TimelineItem = VisitItem | VisitGroupItem | ActivityItem;

type Profile = { id: number; deviceId: number; name: string; browser: string };
type Device = { id: number; name: string };

export type Lane = {
  profileId: number;
  profile: Profile | undefined;
  device: Device | undefined;
  /** Each in time order; this is also the keyboard order of its row. */
  visits: (VisitItem | VisitGroupItem)[];
  activity: ActivityItem[];
  sessions: { start: number; end: number | null }[];
};

/** One lane per browser profile that has anything in the range, ordered like the device list. */
export function buildLanes(
  data: TimelineData,
  devices: readonly Device[],
  profiles: readonly Profile[],
): Lane[] {
  const lanes = new Map<number, Lane>();
  const laneOf = (profileId: number) => {
    let lane = lanes.get(profileId);
    if (!lane) {
      const profile = profiles.find((p) => p.id === profileId);
      const device = profile && devices.find((d) => d.id === profile.deviceId);
      lane = { profileId, profile, device, visits: [], activity: [], sessions: [] };
      lanes.set(profileId, lane);
    }
    return lane;
  };
  if (data.detail === "visits") {
    const visitsById = new Map(data.visits.map((v) => [v.id, v]));
    for (const v of data.visits)
      laneOf(v.profileId).visits.push({ kind: "visit", start: v.start, end: v.end, visit: v });
    for (const i of data.intervals) {
      laneOf(i.profileId).activity.push({
        kind: "interval",
        start: i.start,
        end: i.end,
        state: i.state,
        visit: i.visitId === null ? undefined : visitsById.get(i.visitId),
      });
    }
  } else {
    for (const { profileId, ...group } of data.visitGroups)
      laneOf(profileId).visits.push({ kind: "visitGroup", ...group });
    for (const { profileId, ...segment } of data.activitySegments)
      laneOf(profileId).activity.push({ kind: "segment", ...segment });
  }
  for (const g of data.gaps)
    laneOf(g.profileId).activity.push({
      kind: "gap",
      start: g.start,
      end: g.end,
      cause: g.cause,
    });
  for (const s of data.browserSessions)
    laneOf(s.profileId).sessions.push({ start: s.start, end: s.end });

  const order = (lane: Lane) => {
    const index = profiles.findIndex((p) => p.id === lane.profileId);
    return index === -1 ? profiles.length + lane.profileId : index;
  };
  const lanesInOrder = [...lanes.values()].sort((a, b) => order(a) - order(b));
  for (const lane of lanesInOrder) {
    lane.visits.sort((a, b) => a.start - b.start);
    lane.activity.sort((a, b) => a.start - b.start);
  }
  return lanesInOrder;
}
