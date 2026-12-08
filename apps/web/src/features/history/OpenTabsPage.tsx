import { Button, Card, makeStyles, tokens } from "@fluentui/react-components";
import { ArrowClockwise20Regular } from "@fluentui/react-icons/svg/arrow-clockwise";
import { Type } from "@sinclair/typebox";
import { useT } from "../../app/display.tsx";
import { PageHeader } from "../../components/PageHeader.tsx";
import { historyMessages } from "./messages.ts";
import { OpenTabsContent } from "./OpenTabsPanel.tsx";
import { useOpenTabs } from "./queries.ts";

/** Route search params of this page, merged with the global ones (q, range, from, to). */
export const tabsSearch = Type.Object({});

const useStyles = makeStyles({
  page: { display: "grid", gap: tokens.spacingVerticalL, alignContent: "start", minWidth: 0 },
  // Devices side by side where they fit; minmax(0, …) lets long titles truncate inside a column.
  devices: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 360px), 1fr))",
    gap: `${tokens.spacingVerticalXL} ${tokens.spacingHorizontalXXL}`,
    alignItems: "start",
    "& > *": { minWidth: 0 },
  },
});

/** The open tabs of every device as a page of its own, the same content as History's side panel. */
export function OpenTabsPage() {
  const t = useT(historyMessages);
  const styles = useStyles();
  const query = useOpenTabs(true);
  return (
    <div className={styles.page}>
      <PageHeader
        title={t("tabs.title")}
        description={t("tabs.description")}
        actions={
          <Button
            icon={<ArrowClockwise20Regular />}
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            {t("tabs.reload")}
          </Button>
        }
      />
      <Card>
        <div className={styles.devices}>
          <OpenTabsContent query={query} />
        </div>
      </Card>
    </div>
  );
}
