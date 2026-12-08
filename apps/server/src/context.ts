import type { Database } from "bun:sqlite";
import type { Config } from "./config.ts";
import type { LiveHub } from "./live/hub.ts";
import type { Logger } from "./log.ts";

export type AppContext = {
  db: Database;
  config: Config;
  log: Logger;
  now: () => number;
  live: LiveHub;
};
