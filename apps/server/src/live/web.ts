import { Elysia } from "elysia";
import { LIVE_CLOSE } from "@hb/shared/live";
import { sessionActive } from "../auth/sessions.ts";
import type { AppContext } from "../context.ts";
import { originAllowed, sessionGuard, sessionLimits } from "../http.ts";
import type { LiveHub } from "./hub.ts";

/** Change notifications for signed-in web sessions; the payload names kinds of data, never data. */
export function webLiveRoutes(ctx: AppContext, live: LiveHub) {
  const releases = new Map<string, () => void>();

  return new Elysia().use(sessionGuard(ctx)).ws("/live", {
    // Browsers send cookies with cross-site WebSocket handshakes: only our own origin may connect.
    beforeHandle({ headers, status }) {
      if (!originAllowed(ctx, headers.origin)) return status(403, { code: "bad_origin" });
    },
    open(ws) {
      const { session } = ws.data;
      releases.set(
        ws.id,
        live.add({
          userId: session.userId,
          listens: true,
          isValid: (at) => sessionActive(ctx.db, session.idHash, sessionLimits(ctx), at),
          send: (data) => {
            ws.send(data);
          },
          close: (code, reason) => ws.close(code, reason),
        }),
      );
    },
    message(ws) {
      ws.close(LIVE_CLOSE.badMessage, "unexpected_message");
    },
    close(ws) {
      releases.get(ws.id)?.();
      releases.delete(ws.id);
    },
  });
}
