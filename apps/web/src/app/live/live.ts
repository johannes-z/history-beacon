import {
  LIVE_KINDS,
  MAX_WATCHED_LISTS,
  type WebClientMessage,
  type WebServerMessage,
} from "@hb/shared/live";
import type { ListSpec } from "@hb/shared/visits";
import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { OPEN_TABS_KEY, visitKey } from "../../features/history/queries.ts";
import {
  createStaleRefresher,
  patchIcons,
  placeRows,
  removeVisits,
  type VisitPages,
} from "./cache.ts";
import { connectLive, type LiveStatus } from "./socket.ts";

/** Data the server pushes rows for; after a reconnect it is reloaded, as changes may have been missed. */
const PUSHED: QueryKey[] = [["visits"], ["visit"], OPEN_TABS_KEY];

type Socket = ReturnType<typeof connectLive>;
type Refresher = ReturnType<typeof createStaleRefresher>;

/** Watches registered by mounted views, counted so StrictMode and shared views can register twice. */
function counter<K>() {
  const counts = new Map<K, number>();
  return {
    add(key: K) {
      counts.set(key, (counts.get(key) ?? 0) + 1);
      return () => {
        const n = (counts.get(key) ?? 1) - 1;
        if (n > 0) counts.set(key, n);
        else counts.delete(key);
      };
    },
    keys: () => [...counts.keys()],
  };
}

/** The live channel: tells the server what the views show and applies what it pushes to the query cache. */
export function createLive(qc: QueryClient) {
  const lists = new Map<string, { key: QueryKey; spec: ListSpec }>();
  const listCounts = counter<string>();
  const visits = counter<number>();
  const tabs = counter<"tabs">();
  const statusListeners = new Set<() => void>();
  let status: LiveStatus = "connecting";
  let socket: Socket | null = null;
  let refresher: Refresher | null = null;
  let sent = "";

  const watchMessage = (): WebClientMessage => ({
    type: "watch",
    lists: listCounts
      .keys()
      .slice(-MAX_WATCHED_LISTS)
      .flatMap((id) => {
        const list = lists.get(id);
        return list ? [{ id, ...list.spec }] : [];
      }),
    visitId: visits.keys().at(-1) ?? null,
    tabs: tabs.keys().length > 0,
  });

  const sync = () => {
    const message = watchMessage();
    const json = JSON.stringify(message);
    if (json !== sent && socket?.send(message)) sent = json;
  };

  const watch = (release: () => void) => {
    sync();
    return () => {
      release();
      sync();
    };
  };

  const apply = (m: WebServerMessage) => {
    switch (m.type) {
      case "stale":
        refresher?.add(m.kinds);
        return;
      case "removed":
        removeVisits(qc, m.ids);
        return;
      case "rows": {
        // shortcut: rows pushed before a list's first page arrives are missed until that visit changes again, add a server change sequence if lists show missing rows
        const list = lists.get(m.list);
        if (list)
          qc.setQueryData<VisitPages>(
            list.key,
            (data) => data && placeRows(data, m.upserted, m.dropped, list.spec),
          );
        return;
      }
      case "visit":
        qc.setQueryData(visitKey(m.detail.visit.id), m.detail);
        return;
      case "tabs":
        qc.setQueryData(OPEN_TABS_KEY, m.tabs);
        return;
      case "icons":
        patchIcons(qc, m.icons);
        return;
    }
  };

  const setStatus = (next: LiveStatus) => {
    status = next;
    for (const listener of statusListeners) listener();
  };

  return {
    /** Opens the channel; returns the function that closes it. */
    connect() {
      const ownRefresher = createStaleRefresher(qc);
      refresher = ownRefresher;
      const own = connectLive({
        open(reconnected) {
          sent = "";
          sync();
          if (!reconnected) return;
          for (const queryKey of PUSHED) void qc.invalidateQueries({ queryKey });
          ownRefresher.add(LIVE_KINDS);
        },
        message: apply,
        status: setStatus,
      });
      socket = own;
      return () => {
        own.stop();
        ownRefresher.dispose();
        if (socket === own) socket = null;
        if (refresher === ownRefresher) refresher = null;
      };
    },
    watchList(key: QueryKey, spec: ListSpec) {
      const id = JSON.stringify(key);
      lists.set(id, { key, spec });
      const release = listCounts.add(id);
      return watch(() => {
        release();
        if (!listCounts.keys().includes(id)) lists.delete(id);
      });
    },
    watchVisit: (id: number) => watch(visits.add(id)),
    watchTabs: () => watch(tabs.add("tabs")),
    status: () => status,
    subscribeStatus(listener: () => void) {
      statusListeners.add(listener);
      return () => {
        statusListeners.delete(listener);
      };
    },
  };
}

export type Live = ReturnType<typeof createLive>;
