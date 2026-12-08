import { Link, makeStyles, SearchBox, Tab, TabList } from "@fluentui/react-components";
import { HistoryRegular } from "@fluentui/react-icons/svg/history";
import { OpenRegular } from "@fluentui/react-icons/svg/open";
import { PhoneLaptopRegular } from "@fluentui/react-icons/svg/phone-laptop";
import { useDeferredValue, useState } from "react";
import { usePage } from "../page.tsx";
import { PageShell } from "../PageShell.tsx";
import { BrowserHistory } from "./BrowserHistory.tsx";
import { OtherDevices } from "./OtherDevices.tsx";

type View = "history" | "devices";

const useStyles = makeStyles({
  search: { flex: "1 1 320px", maxWidth: "420px" },
});

/** The browser's own history and its other devices' tabs, shown in place of brave://history (chrome://history). */
export function LocalHistory(props: { webApp: string | null }) {
  const { t } = usePage();
  const styles = useStyles();
  const [view, setView] = useState<View>("history");
  const [query, setQuery] = useState("");
  const text = useDeferredValue(query.trim());

  return (
    <PageShell
      title={t("history.title")}
      header={
        <>
          <SearchBox
            className={styles.search}
            value={query}
            onChange={(_, d) => setQuery(d.value)}
            placeholder={t("history.search")}
            aria-label={t("history.search")}
          />
          {props.webApp ? (
            <Link href={`${props.webApp}/history`}>
              {t("history.openWebApp")} <OpenRegular aria-hidden />
            </Link>
          ) : (
            <Link as="button" onClick={() => void chrome.runtime.openOptionsPage()}>
              {t("popup.connect")}
            </Link>
          )}
        </>
      }
    >
      <TabList
        selectedValue={view}
        onTabSelect={(_, d) => setView(d.value === "devices" ? "devices" : "history")}
      >
        <Tab value="history" icon={<HistoryRegular />}>
          {t("history.viewHistory")}
        </Tab>
        <Tab value="devices" icon={<PhoneLaptopRegular />}>
          {t("history.viewDevices")}
        </Tab>
      </TabList>
      {view === "history" ? (
        <BrowserHistory text={text} onFilterHost={setQuery} />
      ) : (
        <OtherDevices text={text} />
      )}
    </PageShell>
  );
}
