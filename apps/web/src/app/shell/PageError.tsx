import {
  Button,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { useQueryClient, type Query } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { ApiError } from "../api.ts";
import { useT } from "../display.tsx";
import { shellMessages } from "../messages.ts";

const useStyles = makeStyles({ bar: { marginBottom: tokens.spacingVerticalL } });

function shownAndFailed(query: Query) {
  return query.state.status === "error" && query.getObserversCount() > 0;
}

/** What the user can quote: the server's code, else the HTTP status, else the error's kind. */
export function errorCode(error: unknown): string {
  if (error instanceof ApiError)
    return error.code !== "error" || error.status === 0 ? error.code : `HTTP ${error.status}`;
  return error instanceof Error ? error.name : "error";
}

/** One error per page: every failed request still on screen is reported and retried together. */
export function PageError() {
  const t = useT(shellMessages);
  const styles = useStyles();
  const qc = useQueryClient();
  const cache = qc.getQueryCache();
  // A string snapshot stays referentially stable while the set of failed queries is unchanged.
  const failed = useSyncExternalStore(
    (onChange) => cache.subscribe(onChange),
    () =>
      cache
        .getAll()
        .filter(shownAndFailed)
        .map((q) => q.queryHash)
        .join("\n"),
  );
  if (!failed) return null;
  const first = cache.get(failed.split("\n")[0] ?? "");
  return (
    <MessageBar intent="error" className={styles.bar}>
      <MessageBarBody>
        {t("state.loadFailed", { code: errorCode(first?.state.error) })}
      </MessageBarBody>
      <MessageBarActions>
        <Button onClick={() => void qc.refetchQueries({ predicate: shownAndFailed })}>
          {t("state.retry")}
        </Button>
      </MessageBarActions>
    </MessageBar>
  );
}
