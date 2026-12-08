import { Type, type Static, type TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { literals } from "./telemetry.ts";

export const THEMES = ["system", "light", "dark"] as const;
export type ThemePreference = (typeof THEMES)[number];
export const LANGUAGES = ["en", "de"] as const;
export type Language = (typeof LANGUAGES)[number];
export const HISTORY_COLUMNS = [
  "time",
  "title",
  "url",
  "domain",
  "duration",
  "active",
  "device",
  "profile",
  "session",
  "transition",
] as const;
export type HistoryColumn = (typeof HISTORY_COLUMNS)[number];
/** "iso" is YYYY-MM-DD; the others are named by their order and separator. */
export const DATE_STYLES = [
  "region",
  "iso",
  "dmy-dot",
  "dmy-slash",
  "mdy-slash",
  "dmy-dash",
  "mdy-dash",
] as const;
export type DateStyle = (typeof DATE_STYLES)[number];
/** Named by thousands separator, then decimal separator. */
export const NUMBER_FORMATS = [
  "region",
  "comma-dot",
  "dot-comma",
  "space-comma",
  "apostrophe-dot",
] as const;
export type NumberFormatPreference = (typeof NUMBER_FORMATS)[number];

/** Display and formatting settings shared by the web app and the extension pages. */
export const DisplayPreferences = Type.Object({
  theme: literals(THEMES),
  language: literals(["system", ...LANGUAGES]),
  regionFormat: Type.String({ maxLength: 35 }),
  dateStyle: literals(DATE_STYLES),
  numberFormat: literals(NUMBER_FORMATS),
  hourCycle: literals(["region", "h23", "h12"]),
  weekStart: literals(["region", "mon", "sun"]),
  timeZone: Type.String({ maxLength: 64 }),
});
export type DisplayPreferences = Static<typeof DisplayPreferences>;

export const Preferences = Type.Object({
  ...DisplayPreferences.properties,
  columns: Type.Array(literals(HISTORY_COLUMNS), { maxItems: HISTORY_COLUMNS.length }),
  retentionDays: Type.Union([Type.Integer({ minimum: 1, maximum: 36500 }), Type.Null()]),
  sessionGapMinutes: Type.Integer({ minimum: 1, maximum: 1440 }),
  keepFragment: Type.Boolean(),
  excludeLocalNetwork: Type.Boolean(),
});
export type Preferences = Static<typeof Preferences>;

/** regionFormat "" = derived from the language; timeZone "" = the browser's zone. */
export const DEFAULT_PREFERENCES: Preferences = {
  theme: "system",
  language: "system",
  regionFormat: "",
  dateStyle: "region",
  numberFormat: "region",
  hourCycle: "region",
  weekStart: "region",
  timeZone: "",
  columns: ["time", "title", "domain", "duration", "active", "device", "transition"],
  retentionDays: null,
  sessionGapMinutes: 30,
  keepFragment: false,
  excludeLocalNetwork: true,
};

export const DEFAULT_DISPLAY: DisplayPreferences = {
  theme: DEFAULT_PREFERENCES.theme,
  language: DEFAULT_PREFERENCES.language,
  regionFormat: DEFAULT_PREFERENCES.regionFormat,
  dateStyle: DEFAULT_PREFERENCES.dateStyle,
  numberFormat: DEFAULT_PREFERENCES.numberFormat,
  hourCycle: DEFAULT_PREFERENCES.hourCycle,
  weekStart: DEFAULT_PREFERENCES.weekStart,
  timeZone: DEFAULT_PREFERENCES.timeZone,
};

function valueOr<S extends TSchema>(schema: S, value: unknown, fallback: Static<S>): Static<S> {
  return Value.Check(schema, value) ? value : fallback;
}

/**
 * Display settings only affect rendering: a value this build doesn't know (e.g. a format added
 * on a newer server) falls back to its default instead of failing whatever carries it.
 */
export function parseDisplay(value: unknown): DisplayPreferences {
  const get = (key: keyof DisplayPreferences): unknown =>
    typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
  const p = DisplayPreferences.properties;
  const d = DEFAULT_DISPLAY;
  return {
    theme: valueOr(p.theme, get("theme"), d.theme),
    language: valueOr(p.language, get("language"), d.language),
    regionFormat: valueOr(p.regionFormat, get("regionFormat"), d.regionFormat),
    dateStyle: valueOr(p.dateStyle, get("dateStyle"), d.dateStyle),
    numberFormat: valueOr(p.numberFormat, get("numberFormat"), d.numberFormat),
    hourCycle: valueOr(p.hourCycle, get("hourCycle"), d.hourCycle),
    weekStart: valueOr(p.weekStart, get("weekStart"), d.weekStart),
    timeZone: valueOr(p.timeZone, get("timeZone"), d.timeZone),
  };
}

/** Stored JSON may predate newer fields: missing ones take their defaults. */
export function parsePreferences(json: string | null): Preferences {
  if (!json) return DEFAULT_PREFERENCES;
  return Value.Parse(Preferences, { ...DEFAULT_PREFERENCES, ...JSON.parse(json) });
}
