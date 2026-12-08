import { BROWSERS, TRANSITIONS } from "./telemetry.ts";

export const SOURCE_FILTERS = ["live", "import", "synced"] as const;
/** Indexed like Date.getDay(): 0 is Sunday. */
export const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
export type Weekday = (typeof WEEKDAYS)[number];
const WEEKDAY_NAMES = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
] as const;

const TEXT_KEYS = ["domain", "host", "title", "url", "device", "profile", "category"] as const;
type TextKey = (typeof TEXT_KEYS)[number];
const ALIASES: Record<string, TextKey> = { site: "domain" };
const SEARCH_KEYS = [
  ...TEXT_KEYS,
  "site",
  "after",
  "before",
  "browser",
  "duration",
  "type",
  "source",
  "weekday",
  "hour",
] as const;

type Span = { start: number; end: number; negated: boolean };
export type SearchTerm = Span &
  (
    | { kind: "text"; value: string; phrase: boolean }
    | { kind: TextKey; value: string }
    | { kind: "after" | "before"; value: string }
    | { kind: "browser"; value: (typeof BROWSERS)[number] }
    | { kind: "type"; value: (typeof TRANSITIONS)[number] }
    | { kind: "source"; value: (typeof SOURCE_FILTERS)[number] }
    | { kind: "duration"; op: (typeof DURATION_OPS)[number]; ms: number }
    | { kind: "weekday"; value: Weekday }
    | { kind: "hour"; hour: number }
  );

export type SearchErrorCode =
  | "unterminated_quote"
  | "empty_value"
  | "invalid_date"
  | "invalid_duration"
  | "invalid_browser"
  | "invalid_type"
  | "invalid_source"
  | "invalid_weekday"
  | "invalid_hour";
export type SearchError = { start: number; end: number; code: SearchErrorCode };
type ParsedSearch = { terms: SearchTerm[]; errors: SearchError[] };

type RawToken = {
  start: number;
  end: number;
  negated: boolean;
  key: string | null;
  value: string;
  quoted: boolean;
  unterminated: boolean;
};

function readValue(
  q: string,
  i: number,
): { value: string; end: number; quoted: boolean; ok: boolean } {
  if (q[i] === '"') {
    const close = q.indexOf('"', i + 1);
    if (close === -1) return { value: q.slice(i + 1), end: q.length, quoted: true, ok: false };
    return { value: q.slice(i + 1, close), end: close + 1, quoted: true, ok: true };
  }
  let end = i;
  while (end < q.length && !/\s/.test(q[end] ?? "")) end++;
  return { value: q.slice(i, end), end, quoted: false, ok: true };
}

function tokenize(q: string): RawToken[] {
  const tokens: RawToken[] = [];
  let i = 0;
  while (i < q.length) {
    if (/\s/.test(q[i] ?? "")) {
      i++;
      continue;
    }
    const start = i;
    const negated = q[i] === "-" && i + 1 < q.length && !/\s/.test(q[i + 1] ?? "");
    if (negated) i++;
    const keyMatch = /^([a-z]+):/i.exec(q.slice(i));
    const key = keyMatch?.[1]?.toLowerCase();
    if (keyMatch && key && (SEARCH_KEYS as readonly string[]).includes(key)) {
      const v = readValue(q, i + keyMatch[0].length);
      tokens.push({
        start,
        end: v.end,
        negated,
        key,
        value: v.value,
        quoted: v.quoted,
        unterminated: !v.ok,
      });
      i = v.end;
      continue;
    }
    const v = readValue(q, i);
    tokens.push({
      start,
      end: v.end,
      negated,
      key: null,
      value: v.value,
      quoted: v.quoted,
      unterminated: !v.ok,
    });
    i = v.end;
  }
  return tokens;
}

const DURATION_RE = /^(>=|<=|>|<|=)?(\d+(?:\.\d+)?)(ms|s|m|h)?$/i;
const UNIT_MS = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 } as const;
const DURATION_UNITS = ["ms", "s", "m", "h"] as const;
const DURATION_OPS = [">", "<", ">=", "<=", "="] as const;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?$/;

/** Date.parse rolls 2026-02-30 over into March, so day and time ranges are checked explicitly. */
function isValidDate(value: string): boolean {
  const m = DATE_RE.exec(value);
  if (!m) return false;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return (
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= daysInMonth &&
    Number(m[4] ?? 0) < 24 &&
    Number(m[5] ?? 0) < 60 &&
    Number(m[6] ?? 0) < 60
  );
}

function isMember<T extends string>(list: readonly T[], value: string): value is T {
  return (list as readonly string[]).includes(value);
}

export function parseSearch(q: string): ParsedSearch {
  const terms: SearchTerm[] = [];
  const errors: SearchError[] = [];
  for (const t of tokenize(q)) {
    const span = { start: t.start, end: t.end, negated: t.negated };
    const fail = (code: SearchErrorCode) => errors.push({ start: t.start, end: t.end, code });
    if (t.unterminated) fail("unterminated_quote");
    if (t.key === null) {
      if (!t.quoted && !t.negated && t.value.toLowerCase() === "and") continue;
      if (t.value) terms.push({ ...span, kind: "text", value: t.value, phrase: t.quoted });
      continue;
    }
    const value = t.value.trim();
    if (!value) {
      fail("empty_value");
      continue;
    }
    const lower = value.toLowerCase();
    const key = ALIASES[t.key] ?? t.key;
    switch (key) {
      case "after":
      case "before":
        if (!isValidDate(value)) fail("invalid_date");
        else terms.push({ ...span, kind: key, value });
        break;
      case "duration": {
        const m = DURATION_RE.exec(value);
        const op = m?.[1] ?? ">=";
        const unit = m?.[3]?.toLowerCase() ?? "s";
        if (!m || !isMember(DURATION_OPS, op) || !isMember(DURATION_UNITS, unit))
          fail("invalid_duration");
        else
          terms.push({
            ...span,
            kind: "duration",
            op,
            ms: Math.round(Number(m[2]) * UNIT_MS[unit]),
          });
        break;
      }
      case "browser":
        if (isMember(BROWSERS, lower)) terms.push({ ...span, kind: "browser", value: lower });
        else fail("invalid_browser");
        break;
      case "type":
        if (isMember(TRANSITIONS, lower)) terms.push({ ...span, kind: "type", value: lower });
        else fail("invalid_type");
        break;
      case "source":
        if (isMember(SOURCE_FILTERS, lower)) terms.push({ ...span, kind: "source", value: lower });
        else fail("invalid_source");
        break;
      case "weekday": {
        // "mon", "tues" and "monday" all name Monday; two letters would be ambiguous (tu/th, sa/su).
        const day = WEEKDAYS.find(
          (_, i) => lower.length >= 3 && WEEKDAY_NAMES[i]?.startsWith(lower),
        );
        if (day) terms.push({ ...span, kind: "weekday", value: day });
        else fail("invalid_weekday");
        break;
      }
      case "hour":
        if (/^\d{1,2}$/.test(value) && Number(value) < 24)
          terms.push({ ...span, kind: "hour", hour: Number(value) });
        else fail("invalid_hour");
        break;
      default:
        if (isMember(TEXT_KEYS, key)) terms.push({ ...span, kind: key, value });
    }
  }
  return { terms, errors };
}

export function quoteValue(value: string): string {
  return /[\s"]/.test(value) || value.toLowerCase() === "and"
    ? `"${value.replaceAll('"', "")}"`
    : value;
}

/** Positive values of one key, e.g. the device filter's selection. */
export function keyValues(q: string, key: TextKey | "browser" | "source"): string[] {
  return parseSearch(q)
    .terms.filter((t) => t.kind === key && !t.negated)
    .map((t) => ("value" in t ? t.value : ""));
}

/** Rewrites the positive terms of one key; the query string stays the single source of truth. */
export function setKeyValues(
  q: string,
  key: TextKey | "browser" | "source" | "weekday" | "hour",
  values: readonly string[],
): string {
  const aliases = [
    key,
    ...Object.entries(ALIASES)
      .filter(([, v]) => v === key)
      .map(([k]) => k),
  ];
  let out = q;
  for (const t of [...tokenize(q)].reverse()) {
    if (t.key && aliases.includes(t.key) && !t.negated)
      out = out.slice(0, t.start) + out.slice(t.end);
  }
  const added = values.map((v) => `${key}:${quoteValue(v)}`);
  return [out.replace(/\s+/g, " ").trim(), ...added].filter(Boolean).join(" ");
}
