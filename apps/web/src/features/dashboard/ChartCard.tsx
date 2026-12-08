import {
  Card,
  CardHeader,
  makeStyles,
  mergeClasses,
  Text,
  tokens,
} from "@fluentui/react-components";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactElement, ReactNode } from "react";
import { useT } from "../../app/display.tsx";
import { useNarrow } from "../../app/shell/useNarrow.ts";
import { dashboardMessages } from "./messages.ts";

const useStyles = makeStyles({
  // Fluent charts render their hover callout inline; a clipping card squeezes it into the card and scrolls it.
  card: { minWidth: 0, overflow: "visible" },
  wide: { gridColumn: "1 / -1" },
  body: { display: "grid", gap: tokens.spacingVerticalS, minWidth: 0 },
  refreshing: {
    opacity: 0.6,
    transitionProperty: "opacity",
    transitionDuration: tokens.durationNormal,
  },
  muted: { color: tokens.colorNeutralForeground3 },
});

/** A failed request's place in the page; the shell reports the error once and offers the retry. */
export function Unavailable() {
  const t = useT(dashboardMessages);
  const styles = useStyles();
  return <Text className={styles.muted}>{t("state.unavailable")}</Text>;
}

/** A dashboard card with loading, error and empty states; the previous data stays visible while refetching. */
export function ChartCard<T>(props: {
  title: string;
  query: UseQueryResult<T>;
  /** Shown until the first data arrives; shaped like the content. */
  skeleton: ReactNode;
  isEmpty: (data: T) => boolean;
  children: (data: T) => ReactNode;
  action?: ReactElement;
  wide?: boolean;
}) {
  const t = useT(dashboardMessages);
  const styles = useStyles();
  const narrow = useNarrow();
  const { data, error, isPlaceholderData } = props.query;
  let body: ReactNode;
  if (error) {
    body = <Unavailable />;
  } else if (data === undefined) {
    body = props.skeleton;
  } else if (props.isEmpty(data)) {
    body = <Text className={styles.muted}>{t("state.empty")}</Text>;
  } else {
    body = props.children(data);
  }
  return (
    <Card className={mergeClasses(styles.card, props.wide && styles.wide)}>
      <CardHeader
        header={
          <Text as="h2" weight="semibold" size={400}>
            {props.title}
          </Text>
        }
        action={narrow ? undefined : props.action}
      />
      {/* A phone has no room beside the title; the controls get their own row. */}
      {narrow && props.action}
      <div
        className={mergeClasses(styles.body, isPlaceholderData && styles.refreshing)}
        aria-busy={isPlaceholderData}
      >
        {body}
      </div>
    </Card>
  );
}
