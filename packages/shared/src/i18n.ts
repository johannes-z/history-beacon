import { LANGUAGES, type Language } from "./preferences.ts";

type PluralMessage = { one: string; other: string };
type Message = string | PluralMessage;
export type Catalog = Readonly<Record<string, Message>>;
type Params = Readonly<Record<string, string | number>>;
export type Translate<K extends string> = (key: K, params?: Params) => string;

/** Makes a missing or extra key in a translation a type error. */
export type CatalogOf<C extends Catalog> = {
  readonly [K in keyof C]: C[K] extends string ? string : PluralMessage;
};

/** `formatCount` formats the numeric `count` parameter, the quantity a message counts; ids stay as they are. */
export function createTranslator<K extends string>(
  catalog: Readonly<Record<K, Message>>,
  language: Language,
  formatCount: (n: number) => string = String,
): Translate<K> {
  const plurals = new Intl.PluralRules(language);
  return (key, params) => {
    const message = catalog[key];
    if (message === undefined) throw new Error(`Missing message ${key}`);
    const template =
      typeof message === "string"
        ? message
        : plurals.select(Number(params?.count ?? 0)) === "one"
          ? message.one
          : message.other;
    return params
      ? template.replace(/\{(\w+)\}/g, (match, name: string) => {
          const value = params[name];
          if (value === undefined) return match;
          return name === "count" && typeof value === "number" ? formatCount(value) : String(value);
        })
      : template;
  };
}

export function resolveLanguage(
  preference: Language | "system",
  systemLanguages: readonly string[],
): Language {
  if (preference !== "system") return preference;
  for (const tag of systemLanguages) {
    const base = tag.toLowerCase().split("-")[0];
    const match = LANGUAGES.find((l) => l === base);
    if (match) return match;
  }
  return "en";
}
