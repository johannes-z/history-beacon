import { TypeCompiler } from "@sinclair/typebox/compiler";
import { Elysia } from "elysia";
import { LIVE_CLOSE, WebClientMessage, type WebWatch } from "@hb/shared/live";
import { parseSearch } from "@hb/shared/search";
import { sessionActive } from "../auth/sessions.ts";
import type { AppContext } from "../context.ts";
import { filterOf } from "../history/filters.ts";
import { originAllowed, sessionGuard, sessionLimits } from "../http.ts";

const checkMessage = TypeCompiler.Compile(WebClientMessage);
const NOTHING: WebWatch = { lists: [], visitId: null, tabs: false };

/** Live data for signed-in web sessions: each says what it shows, and gets pushed only that. */
export function webLiveRoutes(ctx: AppContext) {
  const connections = new Map<string, { watch: WebWatch; release: () => void }>();

  return new Elysia().use(sessionGuard(ctx)).ws("/live", {
    // Browsers send cookies with cross-site WebSocket handshakes: only our own origin may connect.
    beforeHandle({ headers, status }) {
      if (!originAllowed(ctx, headers.origin)) return status(403, { code: "bad_origin" });
    },
    open(ws) {
      const { session } = ws.data;
      const conn: { watch: WebWatch; release: () => void } = {
        watch: NOTHING,
        release: () => undefined,
      };
      conn.release = ctx.live.add({
        userId: session.userId,
        watch: () => conn.watch,
        isValid: (at) => sessionActive(ctx.db, session.idHash, sessionLimits(ctx), at),
        send: (data) => {
          ws.send(data);
        },
        close: (code, reason) => ws.close(code, reason),
      });
      connections.set(ws.id, conn);
    },
    message(ws, raw) {
      const conn = connections.get(ws.id);
      if (!conn) return;
      if (!checkMessage.Check(raw)) return ws.close(LIVE_CLOSE.badMessage, "bad_message");
      // A list with an unknown zone or an unreadable search loads nothing, so it has no rows to push.
      const lists = raw.lists.filter((list) => {
        try {
          filterOf(ws.data.session.userId, list);
        } catch (err) {
          if (err instanceof RangeError) return false;
          throw err;
        }
        return parseSearch(list.q).errors.length === 0;
      });
      conn.watch = { lists, visitId: raw.visitId, tabs: raw.tabs };
    },
    close(ws) {
      connections.get(ws.id)?.release();
      connections.delete(ws.id);
    },
  });
}
