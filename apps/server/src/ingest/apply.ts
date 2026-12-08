import type { Database } from "bun:sqlite";
import { TypeCompiler } from "@sinclair/typebox/compiler";
import { TelemetryEvent, type Browser, type EventOf, type EventResult } from "@hb/shared/telemetry";
import { isLocalNetworkHost, matchesExclusion, type ExclusionRule } from "@hb/shared/url";
import type { IngestPrincipal } from "../auth/apiKeys.ts";
import { syncedProfile } from "../devices/repo.ts";
import { categorizeDomain } from "../settings/categories.ts";
import { getPreferences } from "../users.ts";
import { internPage } from "./pages.ts";

const checkEvent = TypeCompiler.Compile(TelemetryEvent);

/** Live and synced/imported copies of one visit are matched within this window. */
const DEDUP_WINDOW_MS = 2000;
/** History shows minutes; consecutive synced visits of one URL within one are one entry. */
const MINUTE_MS = 60_000;

const APPLY_ORDER: Record<TelemetryEvent["type"], number> = {
  session_start: 0,
  visit_start: 1,
  visit_title: 2,
  visit_favicon: 2,
  interval: 3,
  visit_end: 4,
  session_end: 5,
  gap: 6,
};

type IngestLimits = {
  clockSkewToleranceMs: number;
  maxIntervalMs: number;
  maxEventAgeMs: number;
};

type VisitRef = {
  id: number;
  started_at: number;
  ended_at: number | null;
  url_id: number;
  host_id: number;
};

class Outcome {
  constructor(
    readonly status: "rejected" | "deferred",
    readonly code: string,
  ) {}
}

/** Applies one batch in a single transaction; every event gets its own result. */
export function applyBatch(
  db: Database,
  principal: IngestPrincipal,
  batch: { sentAt: number; events: unknown[] },
  limits: IngestLimits,
  receivedAt: number,
) {
  const offset = receivedAt - batch.sentAt;
  const shift = Math.abs(offset) > limits.clockSkewToleranceMs ? offset : 0;
  const minAt = receivedAt - limits.maxEventAgeMs;
  const maxAt = receivedAt + limits.clockSkewToleranceMs;
  const { userId } = principal;

  const reporter = db
    .query<{ browser: Browser }, [number]>("SELECT browser FROM browser_profiles WHERE id = ?")
    .get(principal.profileId);
  const exclusions = db
    .query<ExclusionRule, [number, number]>(
      "SELECT kind, value FROM exclusion_rules WHERE user_id = ? AND (profile_id IS NULL OR profile_id = ?)",
    )
    .all(userId, principal.profileId);
  const { excludeLocalNetwork } = getPreferences(db, userId);

  const q = {
    visit: db.query<VisitRef, [number, string]>(
      "SELECT id, started_at, ended_at, url_id, host_id FROM visits WHERE profile_id = ? AND client_id = ?",
    ),
    tombstoned: db.query<{ one: number }, [number, string]>(
      "SELECT 1 AS one FROM tombstones WHERE profile_id = ? AND client_id = ?",
    ),
    // Synced placeholder profiles are per browser; a deleted synced visit stays deleted for every reporter.
    syncedTombstoned: db.query<{ one: number }, [number, string]>(
      `SELECT 1 AS one FROM tombstones t JOIN browser_profiles p ON p.id = t.profile_id
       WHERE p.user_id = ? AND p.installation_id IS NULL AND t.client_id = ? LIMIT 1`,
    ),
    purged: db.query<{ one: number }, [number, number, number]>(
      `SELECT 1 AS one FROM purges WHERE user_id = ?1 AND ?2 BETWEEN from_at AND to_at
         AND ?2 < deleted_at AND (domain_id IS NULL OR domain_id = ?3) LIMIT 1`,
    ),
    session: db.query<{ id: number; ended_at: number | null }, [number, string]>(
      "SELECT id, ended_at FROM browser_sessions WHERE profile_id = ? AND client_id = ?",
    ),
    nearbyVisit: db.query<{ id: number }, [number, number, number, number]>(
      `SELECT id FROM visits WHERE url_id = ?2 AND started_at BETWEEN ?3 AND ?4 AND user_id = ?1 LIMIT 1`,
    ),
    nearbySynced: db.query<
      { id: number; profile_id: number; client_id: string },
      [number, number, number, number]
    >(
      `SELECT id, profile_id, client_id FROM visits
       WHERE url_id = ?2 AND started_at BETWEEN ?3 AND ?4 AND user_id = ?1 AND source = 'synced'`,
    ),
    adjacentSynced: db.query<{ url_id: number }, [number, number, number, number]>(
      `SELECT url_id FROM (SELECT url_id FROM visits WHERE user_id = ?1 AND source = 'synced'
         AND started_at BETWEEN ?2 AND ?3 ORDER BY started_at DESC LIMIT 1)
       UNION ALL
       SELECT url_id FROM (SELECT url_id FROM visits WHERE user_id = ?1 AND source = 'synced'
         AND started_at BETWEEN ?3 AND ?4 ORDER BY started_at LIMIT 1)`,
    ),
    overlapping: db.query<
      { started_at: number; ended_at: number },
      [number, number, number, number]
    >(
      `SELECT started_at, ended_at FROM activity_intervals
       WHERE profile_id = ?1 AND started_at >= ?2 AND started_at < ?4 AND ended_at > ?3
       ORDER BY started_at`,
    ),
  };

  const time = (at: number, reporterClock = true) => {
    const shifted = reporterClock ? at + shift : at;
    if (shifted < minAt || shifted > maxAt) throw new Outcome("rejected", "timestamp_out_of_range");
    return shifted;
  };
  const isTombstoned = (profileId: number, clientId: string) =>
    q.tombstoned.get(profileId, clientId) !== null;
  const isPurged = (at: number, domainId: number) => q.purged.get(userId, at, domainId) !== null;
  const purgedAny = (at: number) => q.purged.get(userId, at, 0) !== null;

  /** A missing parent visit is deferred (it may arrive later) unless it was deleted on purpose. */
  const requireVisit = (visitId: string): VisitRef | "deleted" => {
    const visit = q.visit.get(principal.profileId, visitId);
    if (visit) return visit;
    if (isTombstoned(principal.profileId, visitId)) return "deleted";
    throw new Outcome("deferred", "visit_unknown");
  };

  /** Visits and icons the current event touched; kept only if the event's savepoint is released. */
  let touched = { changed: [] as number[], removed: [] as number[], iconHosts: [] as number[] };

  type Status = "accepted" | "duplicate";
  const handlers: { [T in TelemetryEvent["type"]]: (e: EventOf<T>) => Status } = {
    session_start(e) {
      const r = db
        .query(
          "INSERT INTO browser_sessions (profile_id, client_id, started_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
        )
        .run(principal.profileId, e.sessionId, time(e.at));
      return r.changes ? "accepted" : "duplicate";
    },

    session_end(e) {
      const session = q.session.get(principal.profileId, e.sessionId);
      if (!session) throw new Outcome("deferred", "session_unknown");
      if (session.ended_at !== null) return "duplicate";
      db.query(
        "UPDATE browser_sessions SET ended_at = max(started_at, ?), end_reason = ? WHERE id = ?",
      ).run(time(e.at), e.reason, session.id);
      return "accepted";
    },

    visit_start(e) {
      const synced = e.source === "synced";
      // A synced visit's time comes from the device it was made on, not from the reporter's clock.
      const at = time(e.at, !synced);
      const url = URL.canParse(e.url) ? new URL(e.url) : null;
      if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) {
        throw new Outcome("rejected", "invalid_url");
      }
      const host = url.hostname.toLowerCase();
      if (excludeLocalNetwork && isLocalNetworkHost(host))
        throw new Outcome("rejected", "local_network");
      if (exclusions.some((r) => matchesExclusion(r, host, e.url)))
        throw new Outcome("rejected", "excluded");

      const profileId = synced
        ? syncedProfile(db, userId, reporter?.browser ?? "other", receivedAt)
        : principal.profileId;
      const tombstoned = synced
        ? q.syncedTombstoned.get(userId, e.visitId) !== null
        : isTombstoned(profileId, e.visitId);
      if (tombstoned || q.visit.get(profileId, e.visitId)) return "duplicate";

      const page = internPage(db, url.toString(), e.title ?? "");
      if (isPurged(at, page.domainId)) return "duplicate";
      const live = e.source === "navigation" || e.source === "observed";
      if (
        !live &&
        q.nearbyVisit.get(userId, page.urlId, at - DEDUP_WINDOW_MS, at + DEDUP_WINDOW_MS)
      ) {
        return "duplicate";
      }
      if (synced) {
        const minute = at - (at % MINUTE_MS);
        const adjacent = q.adjacentSynced.all(userId, minute, at, minute + MINUTE_MS - 1);
        if (adjacent.some((v) => v.url_id === page.urlId)) return "duplicate";
      }

      let sessionRowId: number | null = null;
      if (!synced && e.sessionId) {
        const session = q.session.get(profileId, e.sessionId);
        if (!session) throw new Outcome("deferred", "session_unknown");
        sessionRowId = session.id;
      }
      const opener = e.openerVisitId
        ? (q.visit.get(principal.profileId, e.openerVisitId)?.id ?? null)
        : null;

      const inserted = db
        .query(
          `INSERT INTO visits (profile_id, user_id, client_id, page_id, url_id, host_id, session_id, tab_id, window_id,
           started_at, transition, qualifiers, source, opener_visit_id, foreground_ms, active_ms, clock_offset_ms, received_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          profileId,
          userId,
          e.visitId,
          page.pageId,
          page.urlId,
          page.hostId,
          sessionRowId,
          synced ? null : (e.tabId ?? null),
          synced ? null : (e.windowId ?? null),
          at,
          e.transition,
          e.qualifiers.join(","),
          e.source,
          opener,
          live ? 0 : null,
          live ? 0 : null,
          shift,
          receivedAt,
        );
      touched.changed.push(Number(inserted.lastInsertRowid));
      if (e.title) {
        db.query(
          "INSERT INTO title_snapshots (visit_id, title_id, observed_at, client_id) SELECT id, (SELECT title_id FROM pages WHERE id = ?), ?, ? FROM visits WHERE profile_id = ? AND client_id = ?",
        ).run(page.pageId, at, e.eventId, profileId, e.visitId);
      }

      if (live) {
        // Live wins: a synced copy of the same visit is deleted and tombstoned so a re-send can't return it.
        for (const dup of q.nearbySynced.all(
          userId,
          page.urlId,
          at - DEDUP_WINDOW_MS,
          at + DEDUP_WINDOW_MS,
        )) {
          db.query(
            "INSERT OR IGNORE INTO tombstones (profile_id, client_id, deleted_at) VALUES (?, ?, ?)",
          ).run(dup.profile_id, dup.client_id, receivedAt);
          db.query("DELETE FROM visits WHERE id = ?").run(dup.id);
          touched.removed.push(dup.id);
        }
      }
      categorizeDomain(db, userId, page.domainId);
      return "accepted";
    },

    visit_title(e) {
      const visit = requireVisit(e.visitId);
      if (visit === "deleted") return "duplicate";
      const at = time(e.at);
      const urlRow = db
        .query<{ url: string }, [number]>("SELECT url FROM urls WHERE id = ?")
        .get(visit.url_id);
      if (!urlRow) throw new Error("visit without url");
      const page = internPage(db, urlRow.url, e.title);
      const titleId = db
        .query<{ title_id: number }, [number]>("SELECT title_id FROM pages WHERE id = ?")
        .get(page.pageId)?.title_id;
      const inserted = db
        .query(
          "INSERT INTO title_snapshots (visit_id, title_id, observed_at, client_id) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING",
        )
        .run(visit.id, titleId ?? null, at, e.eventId);
      if (!inserted.changes) return "duplicate";
      const latest = db
        .query<{ at: number }, [number]>(
          "SELECT max(observed_at) AS at FROM title_snapshots WHERE visit_id = ?",
        )
        .get(visit.id);
      if (!latest || at >= latest.at) {
        db.query("UPDATE visits SET page_id = ? WHERE id = ?").run(page.pageId, visit.id);
        touched.changed.push(visit.id);
      }
      return "accepted";
    },

    visit_favicon(e) {
      const visit = requireVisit(e.visitId);
      if (visit === "deleted") return "duplicate";
      // The newest report wins, so a late re-delivery can't bring back a replaced icon.
      const r = db
        .query(
          `INSERT INTO host_icons (user_id, host_id, url, updated_at) VALUES (?, ?, ?, ?)
           ON CONFLICT DO UPDATE SET url = excluded.url, updated_at = excluded.updated_at
           WHERE excluded.updated_at > host_icons.updated_at`,
        )
        .run(userId, visit.host_id, e.favIconUrl, time(e.at));
      if (!r.changes) return "duplicate";
      touched.iconHosts.push(visit.host_id);
      return "accepted";
    },

    visit_end(e) {
      const visit = requireVisit(e.visitId);
      if (visit === "deleted") return "duplicate";
      if (visit.ended_at !== null) return "duplicate";
      db.query("UPDATE visits SET ended_at = ?, end_reason = ? WHERE id = ?").run(
        Math.max(time(e.at), visit.started_at),
        e.reason,
        visit.id,
      );
      touched.changed.push(visit.id);
      return "accepted";
    },

    interval(e) {
      const start = time(e.start);
      const end = time(e.end);
      if (end < start) throw new Outcome("rejected", "interval_negative");
      if (end - start > limits.maxIntervalMs) throw new Outcome("rejected", "interval_too_long");
      let visitRowId: number | null = null;
      if (e.visitId) {
        const visit = requireVisit(e.visitId);
        if (visit === "deleted") return "duplicate";
        visitRowId = visit.id;
      }
      if (isTombstoned(principal.profileId, e.eventId) || purgedAny(start)) return "duplicate";
      const exists = db
        .query("SELECT 1 FROM activity_intervals WHERE profile_id = ? AND client_id = ?")
        .get(principal.profileId, e.eventId);
      if (exists) return "duplicate";

      // Defense in depth: overlap with stored intervals is trimmed, so duplicates can't inflate time.
      const segments: [number, number][] = [];
      let cursor = start;
      for (const o of q.overlapping.all(
        principal.profileId,
        start - limits.maxIntervalMs,
        start,
        end,
      )) {
        if (o.started_at > cursor) segments.push([cursor, Math.min(o.started_at, end)]);
        cursor = Math.max(cursor, o.ended_at);
      }
      if (cursor < end) segments.push([cursor, end]);
      if (start === end && cursor === start) segments.push([start, end]);
      if (segments.length === 0) return "duplicate";

      const insert = db.query(
        `INSERT INTO activity_intervals (profile_id, user_id, client_id, visit_id, started_at, ended_at, state)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      let total = 0;
      segments.forEach(([s, en], i) => {
        insert.run(
          principal.profileId,
          userId,
          i === 0 ? e.eventId : `${e.eventId}#${i}`,
          visitRowId,
          s,
          en,
          e.state,
        );
        total += en - s;
      });
      if (visitRowId !== null && (e.state === "active" || e.state === "idle")) {
        db.query(
          `UPDATE visits SET foreground_ms = coalesce(foreground_ms, 0) + ?2,
             active_ms = coalesce(active_ms, 0) + ?3 WHERE id = ?1`,
        ).run(visitRowId, total, e.state === "active" ? total : 0);
        touched.changed.push(visitRowId);
      }
      return "accepted";
    },

    gap(e) {
      const start = time(e.start);
      const end = Math.max(start, time(e.end));
      const r = db
        .query(
          `INSERT INTO gaps (profile_id, user_id, client_id, started_at, ended_at, cause)
           VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
        )
        .run(principal.profileId, userId, e.eventId, start, end, e.cause);
      return r.changes ? "accepted" : "duplicate";
    },
  };

  const apply = (e: TelemetryEvent): Status => {
    switch (e.type) {
      case "session_start":
        return handlers.session_start(e);
      case "session_end":
        return handlers.session_end(e);
      case "visit_start":
        return handlers.visit_start(e);
      case "visit_title":
        return handlers.visit_title(e);
      case "visit_favicon":
        return handlers.visit_favicon(e);
      case "visit_end":
        return handlers.visit_end(e);
      case "interval":
        return handlers.interval(e);
      case "gap":
        return handlers.gap(e);
    }
  };

  const results: EventResult[] = new Array(batch.events.length);
  const valid: { index: number; event: TelemetryEvent }[] = [];
  batch.events.forEach((raw, index) => {
    if (checkEvent.Check(raw)) valid.push({ index, event: raw });
    else {
      const eventId =
        typeof raw === "object" &&
        raw !== null &&
        "eventId" in raw &&
        typeof raw.eventId === "string"
          ? raw.eventId
          : `#${index}`;
      results[index] = { eventId, status: "rejected", code: "invalid_event" };
    }
  });
  valid.sort((a, b) => APPLY_ORDER[a.event.type] - APPLY_ORDER[b.event.type] || a.index - b.index);

  const acceptedTypes = new Set<TelemetryEvent["type"]>();
  const changes = { changed: [] as number[], removed: [] as number[], iconHosts: [] as number[] };
  db.transaction(() => {
    for (const { index, event } of valid) {
      db.run("SAVEPOINT event");
      touched = { changed: [], removed: [], iconHosts: [] };
      try {
        const status = apply(event);
        results[index] = { eventId: event.eventId, status };
        if (status === "accepted") acceptedTypes.add(event.type);
        db.run("RELEASE event");
        changes.changed.push(...touched.changed);
        changes.removed.push(...touched.removed);
        changes.iconHosts.push(...touched.iconHosts);
      } catch (err) {
        db.run("ROLLBACK TO event");
        db.run("RELEASE event");
        if (!(err instanceof Outcome)) throw err;
        results[index] = { eventId: event.eventId, status: err.status, code: err.code };
      }
    }
    const count = (s: EventResult["status"]) => results.filter((r) => r.status === s).length;
    const firstError = results.find((r) => r.status === "rejected");
    db.query(
      `INSERT INTO ingest_batches (profile_id, received_at, sent_at, clock_offset_ms, accepted, duplicate, rejected, deferred, first_error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      principal.profileId,
      receivedAt,
      batch.sentAt,
      offset,
      count("accepted"),
      count("duplicate"),
      count("rejected"),
      count("deferred"),
      firstError && "code" in firstError ? firstError.code : null,
    );
  })();
  return { results, offset, acceptedTypes, changes };
}
