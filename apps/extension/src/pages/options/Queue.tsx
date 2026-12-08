import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  MessageBar,
  MessageBarBody,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
} from "@fluentui/react-components";
import { ArrowClockwise20Regular } from "@fluentui/react-icons/svg/arrow-clockwise";
import { Delete20Regular } from "@fluentui/react-icons/svg/delete";
import { useState } from "react";
import type { WorkerRequest, WorkerStatus } from "../../messages.ts";
import {
  clearFixtures,
  deleteFailed,
  failedItems,
  fixtures,
  retryFailed,
  type QueueItem,
} from "../../store/db.ts";
import { updateSettings, type Settings } from "../../store/settings.ts";
import { errorText, useAction, usePage } from "../page.tsx";
import { Stat } from "../Stat.tsx";
import { Section, useSectionStyles } from "./Section.tsx";

const FAILED_SHOWN = 50;

export function Queue(props: {
  status: WorkerStatus;
  send: (request: WorkerRequest) => Promise<void>;
}) {
  const { t, format } = usePage();
  const styles = useSectionStyles();
  const [failed, setFailed] = useState<QueueItem[] | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const action = useAction();

  const showFailed = () => action.run(async () => setFailed(await failedItems(FAILED_SHOWN)));
  const retry = () =>
    action.run(async () => {
      await retryFailed();
      setFailed(null);
      await props.send({ type: "syncNow" });
    });
  const remove = () =>
    action.run(async () => {
      setConfirmDelete(false);
      await deleteFailed();
      setFailed(null);
      await props.send({ type: "status" });
    });

  return (
    <Section title={t("section.queue")} description={t("queue.explain")}>
      <div className={styles.stack}>
        <div className={styles.stats}>
          <Stat label={t("queue.pending")}>{format.number(props.status.pending)}</Stat>
          <Stat label={t("queue.failed")}>{format.number(props.status.failed)}</Stat>
          <Stat label={t("queue.size")}>
            {t("queue.sizeValue", {
              kb: format.number(Math.round(props.status.queueBytesEstimate / 1024)),
            })}
          </Stat>
          <Stat label={t("queue.nextAttempt")}>
            {props.status.nextAttemptAt ? format.time(props.status.nextAttemptAt) : "–"}
          </Stat>
        </div>
        {action.error !== null && (
          <MessageBar intent="error">
            <MessageBarBody>{errorText(t, action.error)}</MessageBarBody>
          </MessageBar>
        )}
        <div className={styles.row}>
          <Button
            appearance="primary"
            disabled={action.busy || props.status.serverUrl === null}
            onClick={() => void action.run(() => props.send({ type: "syncNow" }))}
          >
            {t("action.syncNow")}
          </Button>
          <Button
            disabled={action.busy || props.status.failed === 0}
            onClick={() => void showFailed()}
          >
            {t("queue.showFailed")}
          </Button>
          <Button
            icon={<ArrowClockwise20Regular />}
            disabled={action.busy || props.status.failed === 0}
            onClick={() => void retry()}
          >
            {t("queue.retry")}
          </Button>
          <Button
            icon={<Delete20Regular />}
            disabled={action.busy || props.status.failed === 0}
            onClick={() => setConfirmDelete(true)}
          >
            {t("queue.delete")}
          </Button>
        </div>
        {failed && failed.length > 0 && (
          <Table size="small">
            <TableHeader>
              <TableRow>
                <TableHeaderCell>{t("queue.time")}</TableHeaderCell>
                <TableHeaderCell>{t("queue.event")}</TableHeaderCell>
                <TableHeaderCell>{t("queue.reason")}</TableHeaderCell>
              </TableRow>
            </TableHeader>
            <TableBody>
              {failed.map((item) => (
                <TableRow key={item.eventId}>
                  <TableCell>{format.dateTime(item.createdAt)}</TableCell>
                  <TableCell>{item.type}</TableCell>
                  <TableCell>{item.lastError ?? "–"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>
      <Dialog open={confirmDelete} onOpenChange={(_, d) => setConfirmDelete(d.open)}>
        <DialogSurface>
          <DialogBody>
            <DialogTitle>{t("queue.delete")}</DialogTitle>
            <DialogContent>
              {t("queue.deleteConfirm", { count: props.status.failed })}
            </DialogContent>
            <DialogActions>
              <Button appearance="primary" onClick={() => void remove()}>
                {t("queue.delete")}
              </Button>
              <Button onClick={() => setConfirmDelete(false)}>{t("action.cancel")}</Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </Section>
  );
}

export function Diagnostics(props: { settings: Settings; status: WorkerStatus }) {
  const { t, format } = usePage();
  const styles = useSectionStyles();
  const action = useAction();
  const at = (ms: number | null) => (ms ? format.dateTime(ms) : "–");
  return (
    <Section title={t("section.diagnostics")}>
      <div className={styles.stack}>
        <dl className={styles.facts}>
          <dt>{t("diag.version")}</dt>
          <dd>{chrome.runtime.getManifest().version}</dd>
          <dt>{t("diag.installation")}</dt>
          <dd>{props.settings.installationId}</dd>
          <dt>{t("diag.trackingSince")}</dt>
          <dd>{at(props.settings.trackingStartedAt)}</dd>
          <dt>{t("connect.state")}</dt>
          <dd>
            {t(`connection.${props.status.connection}`)}
            {props.status.connection === "connected" &&
              ` · ${t(props.status.live ? "connection.live" : "connection.interval")}`}
          </dd>
          <dt>{t("connect.lastSync")}</dt>
          <dd>{at(props.status.lastSuccessAt)}</dd>
          <dt>{t("diag.lastError")}</dt>
          <dd>{props.status.lastError ?? "–"}</dd>
          <dt>{t("diag.runtimeError")}</dt>
          <dd>{props.status.lastRuntimeError ?? "–"}</dd>
          <dt>{t("diag.backoff")}</dt>
          <dd>{format.duration(props.status.backoffMs)}</dd>
          <dt>{t("diag.batchSize")}</dt>
          <dd>{props.settings.batchSize}</dd>
        </dl>
        <Switch
          label={t("diag.recordFixtures")}
          checked={props.settings.recordFixtures}
          disabled={action.busy}
          onChange={(_, d) =>
            void action.run(() =>
              updateSettings({ recordFixtures: d.checked }).then(() => undefined),
            )
          }
        />
        <div className={styles.row}>
          <Button disabled={action.busy} onClick={() => void action.run(downloadFixtures)}>
            {t("diag.downloadFixtures")}
          </Button>
          <Button disabled={action.busy} onClick={() => void action.run(clearFixtures)}>
            {t("diag.clearFixtures")}
          </Button>
        </div>
        {action.error !== null && (
          <MessageBar intent="error">
            <MessageBarBody>{errorText(t, action.error)}</MessageBarBody>
          </MessageBar>
        )}
      </div>
    </Section>
  );
}

async function downloadFixtures() {
  const blob = new Blob([JSON.stringify(await fixtures(), null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `history-beacon-fixtures-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  URL.revokeObjectURL(url);
}
