import type { Static } from "@sinclair/typebox";
import type { LiveKind } from "@hb/shared/live";
import type { IngestBatch, TelemetryEvent } from "@hb/shared/telemetry";
import type { IngestPrincipal } from "../auth/apiKeys.ts";
import type { AppContext } from "../context.ts";
import { publishChanges } from "../live/publish.ts";
import { applyBatch } from "./apply.ts";

const KINDS: Record<TelemetryEvent["type"], LiveKind[]> = {
  session_start: ["visits", "tabs"],
  session_end: ["visits", "tabs"],
  visit_start: ["visits", "tabs"],
  visit_title: ["visits", "tabs"],
  visit_favicon: ["visits", "tabs"],
  visit_end: ["visits", "tabs"],
  interval: ["activity"],
  gap: ["activity"],
};

type IngestOutcome =
  | { ok: true; results: ReturnType<typeof applyBatch>["results"]; serverTime: number }
  | { ok: false; code: "installation_mismatch" };

/** The one ingest path for HTTP batches and live sockets; pushes the changes to the user's web sessions after commit. */
export function ingestEvents(
  ctx: AppContext,
  principal: IngestPrincipal,
  batch: Static<typeof IngestBatch>,
): IngestOutcome {
  if (batch.installationId !== principal.installationId)
    return { ok: false, code: "installation_mismatch" };
  const now = ctx.now();
  touchProfile(ctx, principal, now);
  const { results, acceptedTypes, changes } = applyBatch(ctx.db, principal, batch, ctx.config, now);
  publishChanges(ctx, principal.userId, {
    kinds: [...acceptedTypes].flatMap((t) => KINDS[t]),
    ...changes,
  });
  return { ok: true, results, serverTime: now };
}

/** Feeds the "Live" freshness of the profile's open tabs. */
export function touchProfile(ctx: AppContext, principal: IngestPrincipal, now: number) {
  ctx.db
    .query("UPDATE browser_profiles SET last_seen_at = ? WHERE id = ?")
    .run(now, principal.profileId);
}
