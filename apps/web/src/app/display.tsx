import { createFormatter, type Formatter } from "@hb/shared/format";
import {
  createTranslator,
  resolveLanguage,
  type Catalog,
  type CatalogOf,
  type Translate,
} from "@hb/shared/i18n";
import { DEFAULT_PREFERENCES, type Language, type Preferences } from "@hb/shared/preferences";
import { createContext, useContext, useMemo, type ReactNode } from "react";

type Display = { language: Language; format: Formatter; prefs: Preferences };

const DisplayContext = createContext<Display | null>(null);

export function DisplayProvider(props: { prefs: Preferences | null; children: ReactNode }) {
  const prefs = props.prefs ?? DEFAULT_PREFERENCES;
  const value = useMemo(() => {
    const language = resolveLanguage(prefs.language, navigator.languages);
    return { language, prefs, format: createFormatter(prefs, language, navigator.languages) };
  }, [prefs]);
  return <DisplayContext value={value}>{props.children}</DisplayContext>;
}

export function useDisplay(): Display {
  const ctx = useContext(DisplayContext);
  if (!ctx) throw new Error("useDisplay outside DisplayProvider");
  return ctx;
}

type Messages<C extends Catalog> = { en: C; de: CatalogOf<C> };

/** Each feature owns its catalog (`messages.ts`); a missing German key is a type error. */
export function useT<C extends Catalog>(messages: Messages<C>): Translate<keyof C & string> {
  const { language, format } = useDisplay();
  return useMemo(
    () =>
      createTranslator<keyof C & string>(
        language === "de" ? messages.de : messages.en,
        language,
        format.number,
      ),
    [language, messages, format],
  );
}
