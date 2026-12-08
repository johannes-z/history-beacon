import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import {
  IngestResponse,
  MAX_BATCH_EVENTS,
  type EventResult,
  type TelemetryEvent,
} from "@hb/shared/telemetry";
import { api } from "../../api.ts";
import { historyVisitEvent, visitsBetween } from "../../background/history.ts";
import { loadSanitizer } from "../../store/rules.ts";
import { getSettings } from "../../store/settings.ts";

const DAY_MS = 86_400_000;
const JOB_KEY = "importJob";

/** Why a visit wasn't added: decided in the browser (sanitizing) or by the server's answer. */
export const SKIP_REASONS = [
  "duplicate",
  "synced",
  "rule",
  "local_network",
  "own_origin",
  "sensitive_route",
  "scheme",
  "invalid",
  "too_long",
  "too_old",
  "rejected",
] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];

const ImportJob = Type.Object({
  from: Type.Number(),
  to: Type.Number(),
  /** Start of the next day window: everything before it has been acknowledged by the server. */
  next: Type.Number(),
  includeSynced: Type.Boolean(),
  added: Type.Integer(),
  skipped: Type.Record(Type.String(), Type.Integer()),
});
export type ImportJob = Static<typeof ImportJob>;

export async function loadJob(): Promise<ImportJob | null> {
  const { [JOB_KEY]: job } = await chrome.storage.local.get(JOB_KEY);
  return Value.Check(ImportJob, job) ? job : null;
}

export async function clearJob() {
  await chrome.storage.local.remove(JOB_KEY);
}

/** The range ends where this installation's live tracking began, so imported and live visits don't overlap. */
export async function newJob(
  days: number,
  includeSynced: boolean,
  now: number,
): Promise<ImportJob> {
  const settings = await getSettings();
  const to = Math.min(now, settings.trackingStartedAt);
  const job: ImportJob = {
    from: to - days * DAY_MS,
    to,
    next: to - days * DAY_MS,
    includeSynced,
    added: 0,
    skipped: {},
  };
  await chrome.storage.local.set({ [JOB_KEY]: job });
  return job;
}

export function skippedTotal(job: ImportJob): number {
  return Object.values(job.skipped).reduce((a, b) => a + b, 0);
}

/** The server's answer for one visit as a skip reason; null when it was added. */
function serverReason(result: { status: EventResult["status"]; code?: string }): SkipReason | null {
  if (result.status === "accepted") return null;
  if (result.status === "duplicate") return "duplicate";
  switch (result.code) {
    case "excluded":
      return "rule";
    case "local_network":
      return "local_network";
    case "invalid_url":
      return "invalid";
    case "timestamp_out_of_range":
      return "too_old";
    default:
      return "rejected";
  }
}

/** Walks day windows; the cursor is saved after each acknowledged window, so a closed page resumes there. */
export async function runImport(
  start: ImportJob,
  onProgress: (job: ImportJob) => void,
  signal: AbortSignal,
): Promise<ImportJob> {
  const settings = await getSettings();
  const sanitize = await loadSanitizer();
  let job = start;
  while (job.next < job.to && !signal.aborted) {
    const end = Math.min(job.next + DAY_MS, job.to);
    const skipped = { ...job.skipped };
    const skip = (reason: SkipReason) => {
      skipped[reason] = (skipped[reason] ?? 0) + 1;
    };
    const events: TelemetryEvent[] = [];
    for (const visit of await visitsBetween(job.next, end)) {
      if (!visit.isLocal && !job.includeSynced) {
        skip("synced");
        continue;
      }
      const checked = sanitize(visit.url);
      const event = checked.ok ? await historyVisitEvent(visit, sanitize) : null;
      if (event) events.push(event);
      else skip(checked.ok ? "invalid" : checked.reason);
    }
    let added = 0;
    for (let i = 0; i < events.length; i += MAX_BATCH_EVENTS) {
      const chunk = events.slice(i, i + MAX_BATCH_EVENTS);
      const res = await api(settings, IngestResponse, {
        method: "POST",
        path: "/ingest/events",
        body: {
          installationId: settings.installationId,
          sentAt: Date.now(),
          events: chunk,
        },
      });
      for (const result of res.body?.results ?? []) {
        const reason = serverReason(result);
        if (reason) skip(reason);
        else added++;
      }
    }
    job = { ...job, next: end, added: job.added + added, skipped };
    await chrome.storage.local.set({ [JOB_KEY]: job });
    onProgress(job);
  }
  return job;
}
