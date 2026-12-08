import {
  Button,
  Caption1,
  Combobox,
  Dropdown,
  Field,
  makeStyles,
  mergeClasses,
  MessageBar,
  MessageBarBody,
  Option,
  Radio,
  RadioGroup,
  Text,
  tokens,
  webDarkTheme,
  webLightTheme,
} from "@fluentui/react-components";
import { createFormatter, regionWeekStart, resolveLocale } from "@hb/shared/format";
import { resolveLanguage } from "@hb/shared/i18n";
import {
  DATE_STYLES,
  LANGUAGES,
  NUMBER_FORMATS,
  THEMES,
  type DateStyle,
  type DisplayPreferences,
  type Language,
  type NumberFormatPreference,
  type ThemePreference,
} from "@hb/shared/preferences";
import { Fragment, useState } from "react";
import { useDisplay, useT } from "../../app/display.tsx";
import { useSavePreferences } from "../../app/session.ts";
import { settingsMessages } from "./messages.ts";
import { ErrorBar, SettingsCard, useNotify, useSettingsStyles } from "./ui.tsx";

const LANGUAGE_NAMES: Record<Language, string> = { en: "English", de: "Deutsch" };
const REGION_SUGGESTIONS = [
  "en-US",
  "en-GB",
  "en-IE",
  "en-AU",
  "en-CA",
  "de-DE",
  "de-AT",
  "de-CH",
  "fr-FR",
  "it-IT",
  "es-ES",
  "nl-NL",
  "sv-SE",
  "ja-JP",
];
const THEME_ORDER: readonly ThemePreference[] = ["light", "dark", "system"];
const SAMPLE_NUMBER = 1234.5;
const HOUR_CYCLES = ["region", "h23", "h12"] as const;
const WEEK_STARTS = ["region", "mon", "sun"] as const;
const MAX_TIME_ZONE_OPTIONS = 50;
// 2024-01-07 is a Sunday; adding the week start (0 or 1) gives that weekday.
const SUNDAY_UTC = Date.UTC(2024, 0, 7, 12);

const split = (light: string, dark: string) => `linear-gradient(135deg, ${light} 50%, ${dark} 50%)`;

// The theme cards depict each theme, so they use its colors (from Fluent's themes) whatever theme is active.
const useStyles = makeStyles({
  themes: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(96px, 1fr))",
    gap: tokens.spacingHorizontalM,
    maxWidth: "600px",
  },
  theme: {
    display: "grid",
    gap: tokens.spacingVerticalS,
    padding: tokens.spacingHorizontalS,
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke1}`,
    borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorNeutralBackground1,
    cursor: "pointer",
    ":hover": { border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke1Hover}` },
  },
  // The thicker border takes its width from the padding, so the card doesn't grow when chosen.
  themeOn: {
    padding: `calc(${tokens.spacingHorizontalS} - 1px)`,
    border: `${tokens.strokeWidthThick} solid ${tokens.colorBrandStroke1}`,
    ":hover": { border: `${tokens.strokeWidthThick} solid ${tokens.colorBrandStroke1}` },
  },
  sample: {
    display: "flex",
    height: "72px",
    borderRadius: tokens.borderRadiusMedium,
    overflow: "hidden",
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
  },
  sampleNav: { width: "30%" },
  samplePage: {
    flexGrow: 1,
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    padding: tokens.spacingHorizontalS,
  },
  sampleLine: { height: "8px", width: "70%", borderRadius: tokens.borderRadiusSmall },
  sampleAccent: {
    height: "8px",
    width: "45%",
    borderRadius: tokens.borderRadiusSmall,
    backgroundColor: webLightTheme.colorBrandBackground,
  },
  lightNav: { backgroundColor: webLightTheme.colorNeutralBackground4 },
  lightPage: { backgroundColor: webLightTheme.colorNeutralBackground1 },
  lightLine: { backgroundColor: webLightTheme.colorNeutralStroke1 },
  darkNav: { backgroundColor: webDarkTheme.colorNeutralBackground4 },
  darkPage: { backgroundColor: webDarkTheme.colorNeutralBackground1 },
  darkLine: { backgroundColor: webDarkTheme.colorNeutralStroke2 },
  systemNav: {
    backgroundImage: split(
      webLightTheme.colorNeutralBackground4,
      webDarkTheme.colorNeutralBackground4,
    ),
  },
  systemPage: {
    backgroundImage: split(
      webLightTheme.colorNeutralBackground1,
      webDarkTheme.colorNeutralBackground1,
    ),
  },
  systemLine: { backgroundColor: webLightTheme.colorNeutralStroke1Pressed },
  themeLabel: { display: "flex", alignItems: "center" },
  language: { maxWidth: "600px" },
  dateTime: { display: "flex", flexWrap: "wrap", gap: tokens.spacingHorizontalXXL },
  // Fluent dropdowns are at least 250px wide; narrower columns would make them overflow.
  fields: {
    flex: "1 1 340px",
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(250px, 1fr))",
    gap: tokens.spacingHorizontalL,
    alignContent: "start",
    minWidth: 0,
  },
  preview: { flex: "1 1 260px", alignSelf: "flex-start" },
  previewList: {
    display: "grid",
    gridTemplateColumns: "minmax(90px, auto) minmax(0, 1fr)",
    gap: `${tokens.spacingVerticalXS} ${tokens.spacingHorizontalM}`,
    margin: 0,
  },
  previewValue: { margin: 0, fontVariantNumeric: "tabular-nums", overflowWrap: "anywhere" },
});

function isValidLocale(tag: string) {
  try {
    Intl.getCanonicalLocales(tag);
    return true;
  } catch (err) {
    if (err instanceof RangeError) return false;
    throw err;
  }
}

function isValidTimeZone(zone: string) {
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch (err) {
    if (err instanceof RangeError) return false;
    throw err;
  }
}

function pickDisplay(p: DisplayPreferences): DisplayPreferences {
  return {
    theme: p.theme,
    language: p.language,
    regionFormat: p.regionFormat,
    dateStyle: p.dateStyle,
    numberFormat: p.numberFormat,
    hourCycle: p.hourCycle,
    weekStart: p.weekStart,
    timeZone: p.timeZone,
  };
}

function weekdayName(day: 0 | 1, locale: string) {
  return new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" }).format(
    SUNDAY_UTC + day * 86_400_000,
  );
}

function ThemeChoice(props: { theme: ThemePreference; selected: boolean }) {
  const t = useT(settingsMessages);
  const styles = useStyles();
  const sample = {
    light: [styles.lightNav, styles.lightPage, styles.lightLine],
    dark: [styles.darkNav, styles.darkPage, styles.darkLine],
    system: [styles.systemNav, styles.systemPage, styles.systemLine],
  }[props.theme];
  return (
    <label className={mergeClasses(styles.theme, props.selected && styles.themeOn)}>
      <span className={styles.sample} aria-hidden>
        <span className={mergeClasses(styles.sampleNav, sample[0])} />
        <span className={mergeClasses(styles.samplePage, sample[1])}>
          <span className={mergeClasses(styles.sampleLine, sample[2])} />
          <span className={styles.sampleAccent} />
        </span>
      </span>
      <span className={styles.themeLabel}>
        <Radio value={props.theme} />
        {t(`display.theme.${props.theme}`)}
      </span>
    </label>
  );
}

function Preview(props: { draft: DisplayPreferences; sample: number }) {
  const t = useT(settingsMessages);
  const shared = useSettingsStyles();
  const styles = useStyles();
  const language = resolveLanguage(props.draft.language, navigator.languages);
  const f = createFormatter(props.draft, language, navigator.languages);
  const rows: [string, string][] = [
    [t("display.preview.locale"), f.locale],
    [t("display.preview.timeZone"), f.timeZone],
    [t("display.preview.date"), f.date(props.sample)],
    [t("display.preview.time"), f.time(props.sample)],
    [t("display.preview.dateTime"), f.dateTime(props.sample)],
    [t("display.preview.number"), f.number(1234567.89)],
    [t("display.preview.duration"), f.duration(4_380_000)],
    [
      t("display.preview.weekStart"),
      f.weekStartsOn === null
        ? t("display.weekStart.unknown")
        : weekdayName(f.weekStartsOn, f.locale),
    ],
  ];
  return (
    <section
      className={mergeClasses(shared.panel, styles.preview)}
      aria-labelledby="display-preview"
    >
      <Text as="h3" weight="semibold" id="display-preview" className={shared.heading}>
        {t("display.preview")}
      </Text>
      <dl className={styles.previewList}>
        {rows.map(([label, value]) => (
          <Fragment key={label}>
            <dt className={shared.muted}>{label}</dt>
            <dd className={styles.previewValue}>{value}</dd>
          </Fragment>
        ))}
      </dl>
    </section>
  );
}

function DisplayForm(props: {
  saved: DisplayPreferences;
  pending: boolean;
  onSave: (draft: DisplayPreferences) => void;
}) {
  const t = useT(settingsMessages);
  const shared = useSettingsStyles();
  const styles = useStyles();
  const [draft, setDraft] = useState(props.saved);
  const [sample] = useState(() => Date.now());
  const set = (patch: Partial<DisplayPreferences>) => setDraft({ ...draft, ...patch });

  const language = resolveLanguage(draft.language, navigator.languages);
  const regionValid = draft.regionFormat === "" || isValidLocale(draft.regionFormat);
  const zoneValid = draft.timeZone === "" || isValidTimeZone(draft.timeZone);
  const derivedLocale = resolveLocale(
    { ...draft, regionFormat: "" },
    language,
    navigator.languages,
  );
  const locale = regionValid ? resolveLocale(draft, language, navigator.languages) : derivedLocale;
  const regionDay = regionWeekStart(locale);
  const weekStartValid = draft.weekStart !== "region" || regionDay !== null;
  const valid = regionValid && zoneValid && weekStartValid;
  const dirty = JSON.stringify(draft) !== JSON.stringify(props.saved);
  const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const zoneFilter = draft.timeZone.toLowerCase();
  const zones = Intl.supportedValuesOf("timeZone")
    .filter((z) => z.toLowerCase().includes(zoneFilter))
    .slice(0, MAX_TIME_ZONE_OPTIONS);
  const regionNames = new Intl.DisplayNames([language], { type: "language" });
  // Each choice shows today's date or a sample number as the draft's other settings would format it.
  const formatWith = (patch: Partial<DisplayPreferences>) =>
    createFormatter(
      {
        ...draft,
        regionFormat: regionValid ? draft.regionFormat : "",
        timeZone: zoneValid ? draft.timeZone : "",
        ...patch,
      },
      language,
      navigator.languages,
    );
  const dateLabel = (dateStyle: DateStyle) =>
    t(`display.dateStyle.${dateStyle}`, { example: formatWith({ dateStyle }).date(sample) });
  const numberLabel = (numberFormat: NumberFormatPreference) => {
    const example = formatWith({ numberFormat }).number(SAMPLE_NUMBER);
    return numberFormat === "region" ? t("display.numberFormat.region", { example }) : example;
  };

  return (
    <form
      className={shared.stack}
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) props.onSave(draft);
      }}
    >
      <MessageBar intent="info">
        <MessageBarBody>{t("display.account")}</MessageBarBody>
      </MessageBar>
      <SettingsCard title={t("display.theme")}>
        <RadioGroup
          aria-label={t("display.theme")}
          className={styles.themes}
          value={draft.theme}
          onChange={(_, d) => {
            const theme = THEMES.find((x) => x === d.value);
            if (theme) set({ theme });
          }}
        >
          {THEME_ORDER.map((x) => (
            <ThemeChoice key={x} theme={x} selected={draft.theme === x} />
          ))}
        </RadioGroup>
        <Caption1 className={shared.muted}>{t("display.theme.hint")}</Caption1>
      </SettingsCard>
      <SettingsCard title={t("display.language")}>
        <div className={styles.language}>
          <Field label={t("display.language.field")} hint={t("display.language.hint")}>
            <Dropdown
              value={
                draft.language === "system"
                  ? t("display.language.system", { language: LANGUAGE_NAMES[language] })
                  : LANGUAGE_NAMES[draft.language]
              }
              selectedOptions={[draft.language]}
              onOptionSelect={(_, d) => {
                const value =
                  d.optionValue === "system"
                    ? "system"
                    : LANGUAGES.find((x) => x === d.optionValue);
                if (value) set({ language: value });
              }}
            >
              <Option value="system">
                {t("display.language.system", {
                  language: LANGUAGE_NAMES[resolveLanguage("system", navigator.languages)],
                })}
              </Option>
              {LANGUAGES.map((x) => (
                <Option key={x} value={x}>
                  {LANGUAGE_NAMES[x]}
                </Option>
              ))}
            </Dropdown>
          </Field>
        </div>
      </SettingsCard>
      <SettingsCard title={t("display.dateTime")}>
        <div className={styles.dateTime}>
          <div className={styles.fields}>
            <Field
              label={t("display.region")}
              hint={t("display.region.hint", { locale: derivedLocale })}
              validationState={regionValid ? "none" : "error"}
              validationMessage={regionValid ? undefined : t("display.region.invalid")}
            >
              <Combobox
                freeform
                placeholder={t("display.region.default", { locale: derivedLocale })}
                value={draft.regionFormat}
                selectedOptions={[draft.regionFormat]}
                onChange={(e) => set({ regionFormat: e.target.value.trim() })}
                onOptionSelect={(_, d) => set({ regionFormat: d.optionValue ?? "" })}
              >
                {REGION_SUGGESTIONS.map((tag) => (
                  <Option key={tag} value={tag} text={tag}>
                    {`${regionNames.of(tag) ?? tag} (${tag})`}
                  </Option>
                ))}
              </Combobox>
            </Field>
            <Field label={t("display.dateStyle")}>
              <Dropdown
                value={dateLabel(draft.dateStyle)}
                selectedOptions={[draft.dateStyle]}
                onOptionSelect={(_, d) => {
                  const dateStyle = DATE_STYLES.find((x) => x === d.optionValue);
                  if (dateStyle) set({ dateStyle });
                }}
              >
                {DATE_STYLES.map((x) => (
                  <Option key={x} value={x}>
                    {dateLabel(x)}
                  </Option>
                ))}
              </Dropdown>
            </Field>
            <Field label={t("display.numberFormat")}>
              <Dropdown
                value={numberLabel(draft.numberFormat)}
                selectedOptions={[draft.numberFormat]}
                onOptionSelect={(_, d) => {
                  const numberFormat = NUMBER_FORMATS.find((x) => x === d.optionValue);
                  if (numberFormat) set({ numberFormat });
                }}
              >
                {NUMBER_FORMATS.map((x) => (
                  <Option key={x} value={x}>
                    {numberLabel(x)}
                  </Option>
                ))}
              </Dropdown>
            </Field>
            <Field label={t("display.hourCycle")}>
              <Dropdown
                value={t(`display.hourCycle.${draft.hourCycle}`)}
                selectedOptions={[draft.hourCycle]}
                onOptionSelect={(_, d) => {
                  const hourCycle = HOUR_CYCLES.find((x) => x === d.optionValue);
                  if (hourCycle) set({ hourCycle });
                }}
              >
                {HOUR_CYCLES.map((x) => (
                  <Option key={x} value={x}>
                    {t(`display.hourCycle.${x}`)}
                  </Option>
                ))}
              </Dropdown>
            </Field>
            <Field
              label={t("display.weekStart")}
              hint={weekStartValid ? t("display.weekStart.hint") : undefined}
              validationState={weekStartValid ? "none" : "error"}
              validationMessage={weekStartValid ? undefined : t("display.weekStart.required")}
            >
              <Dropdown
                value={
                  draft.weekStart === "region"
                    ? t("display.weekStart.region", {
                        day:
                          regionDay === null
                            ? t("display.weekStart.unknown")
                            : weekdayName(regionDay, locale),
                      })
                    : t(`display.weekStart.${draft.weekStart}`)
                }
                selectedOptions={[draft.weekStart]}
                onOptionSelect={(_, d) => {
                  const weekStart = WEEK_STARTS.find((x) => x === d.optionValue);
                  if (weekStart) set({ weekStart });
                }}
              >
                {WEEK_STARTS.map((x) => (
                  <Option key={x} value={x}>
                    {x === "region"
                      ? t("display.weekStart.region", {
                          day:
                            regionDay === null
                              ? t("display.weekStart.unknown")
                              : weekdayName(regionDay, locale),
                        })
                      : t(`display.weekStart.${x}`)}
                  </Option>
                ))}
              </Dropdown>
            </Field>
            <Field
              label={t("display.timeZone")}
              hint={t("display.timeZone.hint", { zone: browserZone })}
              validationState={zoneValid ? "none" : "error"}
              validationMessage={zoneValid ? undefined : t("display.timeZone.invalid")}
            >
              <Combobox
                freeform
                placeholder={t("display.timeZone.default", { zone: browserZone })}
                value={draft.timeZone}
                selectedOptions={[draft.timeZone]}
                onChange={(e) => set({ timeZone: e.target.value.trim() })}
                onOptionSelect={(_, d) => set({ timeZone: d.optionValue ?? "" })}
              >
                {zones.map((z) => (
                  <Option key={z} value={z}>
                    {z}
                  </Option>
                ))}
              </Combobox>
            </Field>
          </div>
          {regionValid && zoneValid && <Preview draft={draft} sample={sample} />}
        </div>
        <Caption1 className={shared.muted}>{t("display.exportNote")}</Caption1>
      </SettingsCard>
      <div className={shared.row}>
        <Button type="submit" appearance="primary" disabled={!dirty || !valid || props.pending}>
          {t("action.save")}
        </Button>
        <Button disabled={!dirty} onClick={() => setDraft(props.saved)}>
          {t("action.discard")}
        </Button>
      </div>
    </form>
  );
}

export function DisplaySection() {
  const { prefs } = useDisplay();
  const t = useT(settingsMessages);
  const notify = useNotify();
  const save = useSavePreferences();
  const saved = pickDisplay(prefs);
  const styles = useSettingsStyles();
  return (
    <div className={styles.stack}>
      <ErrorBar error={save.error} />
      {/* Keyed by the saved values: a save (or a change from elsewhere) starts a fresh draft. */}
      <DisplayForm
        key={JSON.stringify(saved)}
        saved={saved}
        pending={save.isPending}
        onSave={(draft) => save.mutate(draft, { onSuccess: () => notify(t("saved")) })}
      />
    </div>
  );
}
