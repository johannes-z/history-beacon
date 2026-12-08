import type { LogLevel } from "./config.ts";

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export type Fields = Record<string, string | number | boolean | null | undefined>;
export type Logger = Record<LogLevel, (msg: string, fields?: Fields) => void>;

/** JSON lines on stdout. Callers pass only non-sensitive fields: never keys, tokens, URLs or payloads. */
export function createLogger(level: LogLevel): Logger {
  const write = (l: LogLevel) => (msg: string, fields?: Fields) => {
    if (ORDER[l] < ORDER[level]) return;
    process.stdout.write(
      `${JSON.stringify({ time: new Date().toISOString(), level: l, msg, ...fields })}\n`,
    );
  };
  return { debug: write("debug"), info: write("info"), warn: write("warn"), error: write("error") };
}
