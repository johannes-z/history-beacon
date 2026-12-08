import type {
  DateStyle,
  DisplayPreferences,
  Language,
  NumberFormatPreference,
} from "./preferences.ts";

const DATE_PATTERNS: Record<Exclude<DateStyle, "region">, string> = {
  iso: "YYYY-MM-DD",
  "dmy-dot": "DD.MM.YYYY",
  "dmy-slash": "DD/MM/YYYY",
  "mdy-slash": "MM/DD/YYYY",
  "dmy-dash": "DD-MM-YYYY",
  "mdy-dash": "MM-DD-YYYY",
};

// No-break space: a number never wraps at its thousands separator.
const SEPARATORS: Record<
  Exclude<NumberFormatPreference, "region">,
  { group: string; decimal: string }
> = {
  "comma-dot": { group: ",", decimal: "." },
  "dot-comma": { group: ".", decimal: "," },
  "space-comma": { group: " ", decimal: "," },
  "apostrophe-dot": { group: "'", decimal: "." },
};

const DURATION_UNITS: Record<Language, { h: string; m: string; s: string; sep: string }> = {
  en: { h: "h", m: "m", s: "s", sep: "" },
  de: { h: "Std.", m: "Min.", s: "Sek.", sep: " " },
};

export type Formatter = {
  locale: string;
  timeZone: string;
  /** 0 = Sunday, 1 = Monday; null when the region's week start is unknown. */
  weekStartsOn: 0 | 1 | null;
  date: (ms: number) => string;
  time: (ms: number) => string;
  dateTime: (ms: number) => string;
  number: (n: number) => string;
  percent: (ratio: number) => string;
  /** Decimal units (1 kB = 1000 B), as Intl's unit names mean them. */
  bytes: (n: number) => string;
  duration: (ms: number | null) => string;
};

const BYTE_UNITS = ["byte", "kilobyte", "megabyte", "gigabyte", "terabyte"] as const;

export function resolveLocale(
  prefs: DisplayPreferences,
  language: Language,
  systemLanguages: readonly string[],
): string {
  if (prefs.regionFormat) return prefs.regionFormat;
  return systemLanguages.find((tag) => tag.toLowerCase().split("-")[0] === language) ?? language;
}

type WeekInfoLocale = Intl.Locale & {
  getWeekInfo?: () => { firstDay: number };
  weekInfo?: { firstDay: number };
};

/** Intl.Locale week info isn't available everywhere (Firefox); callers must handle null. */
export function regionWeekStart(locale: string): 0 | 1 | null {
  const loc: WeekInfoLocale = new Intl.Locale(locale);
  const firstDay = loc.getWeekInfo?.().firstDay ?? loc.weekInfo?.firstDay;
  if (firstDay === undefined) return null;
  return firstDay === 7 ? 0 : 1;
}

function pad(n: number, width = 2) {
  return String(n).padStart(width, "0");
}

export function formatDuration(ms: number | null, language: Language): string {
  if (ms === null) return "—";
  const u = DURATION_UNITS[language];
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds}${u.sep}${u.s}`;
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  if (h === 0) return `${m}${u.sep}${u.m}`;
  return m === 0 ? `${h}${u.sep}${u.h}` : `${h}${u.sep}${u.h} ${m}${u.sep}${u.m}`;
}

export function createFormatter(
  prefs: DisplayPreferences,
  language: Language,
  systemLanguages: readonly string[],
): Formatter {
  const locale = resolveLocale(prefs, language, systemLanguages);
  const timeZone = prefs.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const hourCycle = prefs.hourCycle === "region" ? undefined : prefs.hourCycle;
  const timeFmt = new Intl.DateTimeFormat(locale, {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle,
  });
  const regionDate = new Intl.DateTimeFormat(locale, { timeZone, dateStyle: "medium" });
  const numericParts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const pattern = prefs.dateStyle === "region" ? null : DATE_PATTERNS[prefs.dateStyle];
  const date = pattern
    ? (ms: number) => {
        const p = Object.fromEntries(numericParts.formatToParts(ms).map((x) => [x.type, x.value]));
        return pattern
          .replace("YYYY", p.year ?? "")
          .replace("MM", p.month ?? "")
          .replace("DD", p.day ?? "");
      }
    : (ms: number) => regionDate.format(ms);
  const separators = prefs.numberFormat === "region" ? null : SEPARATORS[prefs.numberFormat];
  // A chosen thousands separator groups every number, also in regions that skip 4-digit grouping.
  const grouping = separators ? { useGrouping: "always" as const } : {};
  const numberFmt = new Intl.NumberFormat(locale, grouping);
  const percentFmt = new Intl.NumberFormat(locale, {
    style: "percent",
    maximumFractionDigits: 0,
    ...grouping,
  });
  const byteFmts = BYTE_UNITS.map(
    (unit) =>
      new Intl.NumberFormat(locale, {
        style: "unit",
        unit,
        unitDisplay: "short",
        maximumFractionDigits: unit === "byte" ? 0 : 1,
        ...grouping,
      }),
  );
  const formatNumber = (fmt: Intl.NumberFormat, n: number) =>
    separators
      ? fmt
          .formatToParts(n)
          .map((p) =>
            p.type === "group"
              ? separators.group
              : p.type === "decimal"
                ? separators.decimal
                : p.value,
          )
          .join("")
      : fmt.format(n);
  const weekStartsOn =
    prefs.weekStart === "mon" ? 1 : prefs.weekStart === "sun" ? 0 : regionWeekStart(locale);
  return {
    locale,
    timeZone,
    weekStartsOn,
    date,
    time: (ms) => timeFmt.format(ms),
    dateTime: (ms) => `${date(ms)} ${timeFmt.format(ms)}`,
    number: (n) => formatNumber(numberFmt, n),
    percent: (r) => formatNumber(percentFmt, r),
    bytes: (n) => {
      const exp = Math.min(BYTE_UNITS.length - 1, n < 1000 ? 0 : Math.floor(Math.log10(n) / 3));
      const fmt = byteFmts[exp] ?? numberFmt;
      return formatNumber(fmt, n / 1000 ** exp);
    },
    duration: (ms) => formatDuration(ms, language),
  };
}

// Building a formatter costs more than formatting: offset sampling over years calls this thousands of times.
const partsFormats = new Map<string, Intl.DateTimeFormat>();

/** Wall-clock parts of an instant in a time zone, used for bucketing and ISO input. */
export function zonedParts(ms: number, timeZone: string) {
  let f = partsFormats.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      weekday: "short",
    });
    partsFormats.set(timeZone, f);
  }
  const p = Object.fromEntries(f.formatToParts(ms).map((x) => [x.type, x.value]));
  return {
    year: Number(p.year),
    month: Number(p.month),
    day: Number(p.day),
    hour: Number(p.hour),
    minute: Number(p.minute),
    second: Number(p.second),
    weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday ?? ""),
  };
}

/** Converts a wall-clock time in a zone to UTC ms (handles DST by re-checking the offset). */
export function zonedToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): number {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const offsetAt = (ms: number) => {
    const p = zonedParts(ms, timeZone);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - ms;
  };
  const first = guess - offsetAt(guess);
  return guess - offsetAt(first);
}

/** Parses "YYYY-MM-DD" or "YYYY-MM-DDTHH:mm" as wall-clock time in the given zone. */
export function parseLocalDateTime(value: string, timeZone: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(value);
  if (!m) return null;
  return zonedToUtc(
    Number(m[1]),
    Number(m[2]),
    Number(m[3]),
    Number(m[4] ?? 0),
    Number(m[5] ?? 0),
    timeZone,
  );
}

export function isoDay(ms: number, timeZone: string): string {
  const p = zonedParts(ms, timeZone);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}
