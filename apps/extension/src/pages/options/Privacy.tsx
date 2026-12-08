import {
  Body1,
  Button,
  Caption1,
  Dropdown,
  Field,
  Input,
  MessageBar,
  MessageBarBody,
  Option,
  Tag,
  TagGroup,
  Text,
} from "@fluentui/react-components";
import {
  EXCLUSION_KINDS,
  type ExclusionKind,
  type ExclusionRule,
  type SanitizeResult,
} from "@hb/shared/url";
import { useState } from "react";
import { ask } from "../../messages.ts";
import { loadSanitizer } from "../../store/rules.ts";
import { updateSettings, type ServerConfig, type Settings } from "../../store/settings.ts";
import { errorText, useAction, usePage } from "../page.tsx";
import { FormActions, FormRow } from "./FormRow.tsx";
import { Section, useSectionStyles } from "./Section.tsx";

export function Transparency() {
  const { t } = usePage();
  const styles = useSectionStyles();
  return (
    <Section title={t("section.transparency")}>
      <Body1>{t("privacy.collectedIntro")}</Body1>
      <ul className={styles.list}>
        <li>{t("privacy.collectedVisits")}</li>
        <li>{t("privacy.collectedTime")}</li>
        <li>{t("privacy.collectedDevice")}</li>
        <li>{t("privacy.collectedSynced")}</li>
      </ul>
      <Body1>{t("privacy.neverIntro")}</Body1>
      <ul className={styles.list}>
        <li>{t("privacy.neverContent")}</li>
        <li>{t("privacy.neverIncognito")}</li>
        <li>{t("privacy.neverSecrets")}</li>
        <li>{t("privacy.neverOther")}</li>
      </ul>
    </Section>
  );
}

function RuleTags(props: {
  label: string;
  rules: ExclusionRule[];
  onRemove?: (index: number) => void;
}) {
  const { t } = usePage();
  const styles = useSectionStyles();
  return (
    <TagGroup
      className={styles.tags}
      aria-label={props.label}
      onDismiss={(_, d) => props.onRemove?.(Number(d.value))}
    >
      {props.rules.map((rule, i) => (
        <Tag
          key={`${rule.kind}:${rule.value}`}
          value={String(i)}
          appearance={props.onRemove ? "filled" : "outline"}
          dismissible={props.onRemove !== undefined}
          dismissIcon={{ "aria-label": t("rules.remove", { rule: rule.value }) }}
          secondaryText={t(`rules.kind.${rule.kind}`)}
        >
          {rule.value}
        </Tag>
      ))}
    </TagGroup>
  );
}

function resultText(t: ReturnType<typeof usePage>["t"], result: SanitizeResult): string {
  return result.ok
    ? t("tester.sent", { url: result.url })
    : t("tester.dropped", { reason: t(`reason.${result.reason}`) });
}

export function LocalRules(props: { settings: Settings; server: ServerConfig | null }) {
  const { t } = usePage();
  const styles = useSectionStyles();
  const [kind, setKind] = useState<ExclusionKind>("host");
  const [value, setValue] = useState("");
  const [testUrl, setTestUrl] = useState("");
  const [testResult, setTestResult] = useState<SanitizeResult | null>(null);
  const action = useAction();
  const rules = props.settings.localRules;
  const serverRules = props.server?.rules.exclusions ?? [];
  const serverRulesText = t("rules.server", { count: serverRules.length });

  const saveExclusions = (exclusions: ExclusionRule[]) =>
    action.run(async () => {
      await updateSettings({ localRules: { ...rules, exclusions } });
      await ask({ type: "settingsChanged" });
    });

  const add = () => {
    const v = value.trim().toLowerCase();
    if (!v || rules.exclusions.some((r) => r.kind === kind && r.value === v)) return;
    setValue("");
    void saveExclusions([...rules.exclusions, { kind, value: v }]);
  };

  const test = () =>
    action.run(async () => {
      const sanitize = await loadSanitizer();
      setTestResult(sanitize(testUrl.trim()));
    });

  return (
    <Section title={t("section.rules")} description={t("rules.explain")}>
      <div className={styles.stack}>
        <Text weight="semibold">{t("rules.local")}</Text>
        {rules.exclusions.length === 0 ? (
          <Caption1 className={styles.muted}>{t("rules.none")}</Caption1>
        ) : (
          <RuleTags
            label={t("rules.local")}
            rules={rules.exclusions}
            onRemove={(i) => void saveExclusions(rules.exclusions.filter((_, j) => j !== i))}
          />
        )}
        <FormRow>
          <Field label={t("rules.kind")}>
            <Dropdown
              value={t(`rules.kind.${kind}`)}
              selectedOptions={[kind]}
              onOptionSelect={(_, d) => {
                const next = EXCLUSION_KINDS.find((k) => k === d.optionValue);
                if (next) setKind(next);
              }}
            >
              {EXCLUSION_KINDS.map((k) => (
                <Option key={k} value={k}>
                  {t(`rules.kind.${k}`)}
                </Option>
              ))}
            </Dropdown>
          </Field>
          <Field label={t("rules.value")} hint={t(`rules.hint.${kind}`)}>
            <Input
              value={value}
              onChange={(_, d) => setValue(d.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") add();
              }}
            />
          </Field>
          <FormActions>
            <Button disabled={!value.trim() || action.busy} onClick={add}>
              {t("action.add")}
            </Button>
          </FormActions>
        </FormRow>
        <Caption1 className={styles.muted}>{serverRulesText}</Caption1>
        {serverRules.length > 0 && <RuleTags label={serverRulesText} rules={serverRules} />}
        <FormRow>
          <Field label={t("tester.label")} hint={t("tester.hint")}>
            <Input
              value={testUrl}
              onChange={(_, d) => setTestUrl(d.value)}
              placeholder="https://example.com/page?q=1"
            />
          </Field>
          <FormActions>
            <Button disabled={!testUrl.trim() || action.busy} onClick={() => void test()}>
              {t("tester.run")}
            </Button>
          </FormActions>
        </FormRow>
        {testResult && (
          <MessageBar intent={testResult.ok ? "info" : "warning"}>
            <MessageBarBody>{resultText(t, testResult)}</MessageBarBody>
          </MessageBar>
        )}
        {action.error !== null && (
          <MessageBar intent="error">
            <MessageBarBody>{errorText(t, action.error)}</MessageBarBody>
          </MessageBar>
        )}
      </div>
    </Section>
  );
}
