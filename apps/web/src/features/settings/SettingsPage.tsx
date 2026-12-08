import {
  Dropdown,
  makeStyles,
  MessageBar,
  MessageBarBody,
  Option,
  Tab,
  TabList,
  Toaster,
  tokens,
} from "@fluentui/react-components";
import { ArrowDownload20Regular } from "@fluentui/react-icons/svg/arrow-download";
import { Database20Regular } from "@fluentui/react-icons/svg/database";
import { Laptop20Regular } from "@fluentui/react-icons/svg/laptop";
import { PaintBrush20Regular } from "@fluentui/react-icons/svg/paint-brush";
import { People20Regular } from "@fluentui/react-icons/svg/people";
import { PersonKey20Regular } from "@fluentui/react-icons/svg/person-key";
import { Phone20Regular } from "@fluentui/react-icons/svg/phone";
import { Pulse20Regular } from "@fluentui/react-icons/svg/pulse";
import { Shield20Regular } from "@fluentui/react-icons/svg/shield";
import { Tag20Regular } from "@fluentui/react-icons/svg/tag";
import { Type } from "@sinclair/typebox";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useT } from "../../app/display.tsx";
import { useMe } from "../../app/session.ts";
import { useNarrow } from "../../app/shell/useNarrow.ts";
import { PageHeader } from "../../components/PageHeader.tsx";
import { AdminSection } from "./AdminSection.tsx";
import { CategoriesSection } from "./CategoriesSection.tsx";
import { DataSection, DiagnosticsSection } from "./DataSection.tsx";
import { DevicesSection } from "./devices/DevicesSection.tsx";
import { SyncedDevicesSection } from "./devices/SyncedDevicesSection.tsx";
import { DisplaySection } from "./DisplaySection.tsx";
import { settingsMessages } from "./messages.ts";
import { PrivacySection } from "./PrivacySection.tsx";
import { SessionsSection } from "./SessionsSection.tsx";
import { SystemSection } from "./SystemSection.tsx";
import { TOASTER_ID } from "./ui.tsx";

/** Route search params of this page, merged with the global ones (q, range, from, to). */
export const settingsSearch = Type.Object({});

const SECTIONS = {
  display: { component: DisplaySection, icon: PaintBrush20Regular },
  devices: { component: DevicesSection, icon: Laptop20Regular },
  "web-sessions": { component: SessionsSection, icon: PersonKey20Regular },
  "synced-devices": { component: SyncedDevicesSection, icon: Phone20Regular },
  privacy: { component: PrivacySection, icon: Shield20Regular },
  categories: { component: CategoriesSection, icon: Tag20Regular },
  data: { component: DataSection, icon: ArrowDownload20Regular },
  diagnostics: { component: DiagnosticsSection, icon: Pulse20Regular },
  admin: { component: AdminSection, icon: People20Regular },
  system: { component: SystemSection, icon: Database20Regular },
} as const;
const ADMIN_SECTIONS: readonly SectionKey[] = ["admin", "system"];
type SectionKey = keyof typeof SECTIONS;
const SECTION_KEYS = Object.keys(SECTIONS).filter((k): k is SectionKey => k in SECTIONS);

const useStyles = makeStyles({
  root: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: tokens.spacingVerticalXL,
    maxWidth: "1400px",
  },
  layout: { display: "flex", gap: tokens.spacingHorizontalXXL, alignItems: "start" },
  narrowLayout: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: tokens.spacingVerticalL,
  },
  tabs: { flexShrink: 0 },
  content: { flex: 1, minWidth: 0 },
});

export function SettingsPage() {
  const t = useT(settingsMessages);
  const styles = useStyles();
  const narrow = useNarrow();
  const navigate = useNavigate();
  const me = useMe();
  const requested = useParams({ strict: false }).section ?? "display";
  const visible = SECTION_KEYS.filter(
    (k) => !ADMIN_SECTIONS.includes(k) || me.data?.user.isAdmin === true,
  );
  const current = visible.find((k) => k === requested);
  const Section = current ? SECTIONS[current].component : null;
  const open = (section: string) =>
    void navigate({ to: "/settings/$section", params: { section } });

  return (
    <div className={styles.root}>
      <Toaster toasterId={TOASTER_ID} position="bottom-end" />
      <PageHeader title={t("title")} />
      <div className={narrow ? styles.narrowLayout : styles.layout}>
        {/* A phone can't show all sections side by side; a scrolling tab strip hides most of them. */}
        {narrow ? (
          <Dropdown
            aria-label={t("section.label")}
            value={current ? t(`section.${current}`) : ""}
            selectedOptions={current ? [current] : []}
            onOptionSelect={(_, d) => {
              if (d.optionValue) open(d.optionValue);
            }}
          >
            {visible.map((k) => (
              <Option key={k} value={k}>
                {t(`section.${k}`)}
              </Option>
            ))}
          </Dropdown>
        ) : (
          <TabList
            className={styles.tabs}
            vertical
            selectedValue={current ?? null}
            onTabSelect={(_, d) => open(String(d.value))}
          >
            {visible.map((k) => {
              const Icon = SECTIONS[k].icon;
              return (
                <Tab key={k} value={k} icon={<Icon />}>
                  {t(`section.${k}`)}
                </Tab>
              );
            })}
          </TabList>
        )}
        <div className={styles.content}>
          {Section ? (
            <Section />
          ) : (
            <MessageBar intent="warning">
              <MessageBarBody>{t("section.unknown")}</MessageBarBody>
            </MessageBar>
          )}
        </div>
      </div>
    </div>
  );
}
