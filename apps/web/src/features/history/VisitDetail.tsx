import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Link,
  makeStyles,
  Skeleton,
  SkeletonItem,
  Subtitle2,
  Text,
  tokens,
} from "@fluentui/react-components";
import { BROWSERS, INTERVAL_STATES, VISIT_END_REASONS, VISIT_SOURCES } from "@hb/shared/telemetry";
import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useDisplay, useT } from "../../app/display.tsx";
import { SkeletonLines } from "../../components/Skeletons.tsx";
import { isWebUrl, oneOf, PageLink, transitionLabel } from "./cells.tsx";
import { displayTitle } from "./listItems.ts";
import { historyMessages } from "./messages.ts";
import { useVisit } from "./queries.ts";
import { errorCode } from "../../app/shell/PageError.tsx";

const useStyles = makeStyles({
  content: { display: "grid", gap: tokens.spacingVerticalM },
  url: { overflowWrap: "anywhere", color: tokens.colorNeutralForeground3 },
  muted: { color: tokens.colorNeutralForeground3 },
  fields: {
    display: "grid",
    gridTemplateColumns: "max-content 1fr",
    columnGap: tokens.spacingHorizontalL,
    rowGap: tokens.spacingVerticalXS,
    margin: 0,
    "& dd": { margin: 0 },
  },
  list: { margin: 0, paddingInlineStart: tokens.spacingHorizontalL },
  valuePlaceholder: { width: "160px", maxWidth: "100%" },
});

const DETAIL_FIELDS = [
  "detail.started",
  "detail.ended",
  "detail.duration",
  "detail.foreground",
  "detail.active",
  "detail.device",
  "detail.source",
  "detail.transition",
] as const;

function Field(props: { label: string; children: ReactNode }) {
  return (
    <>
      <dt>
        <Text weight="semibold">{props.label}</Text>
      </dt>
      <dd>{props.children}</dd>
    </>
  );
}

function DetailBody(props: { id: number }) {
  const t = useT(historyMessages);
  const styles = useStyles();
  const { format } = useDisplay();
  const navigate = useNavigate({ from: "/history" });
  const query = useVisit(props.id);
  const copy = useMutation({ mutationFn: (url: string) => navigator.clipboard.writeText(url) });

  if (query.isPending)
    return (
      <div className={styles.content}>
        <SkeletonLines lines={2} size={20} />
        <dl className={styles.fields}>
          {DETAIL_FIELDS.map((key) => (
            <Field key={key} label={t(key)}>
              <Skeleton>
                <SkeletonItem size={16} className={styles.valuePlaceholder} />
              </Skeleton>
            </Field>
          ))}
        </dl>
      </div>
    );
  if (query.isError || query.data === null)
    return (
      <Text className={styles.muted}>
        {query.isError ? t("detail.unavailable") : t("detail.notFound")}
      </Text>
    );

  const { visit, titles, intervals, openerVisitId } = query.data;
  const source = oneOf(VISIT_SOURCES, visit.source) ? t(`source.${visit.source}`) : visit.source;
  const endReason =
    visit.endReason === null
      ? null
      : oneOf(VISIT_END_REASONS, visit.endReason)
        ? t(`endReason.${visit.endReason}`)
        : visit.endReason;

  return (
    <div className={styles.content}>
      <div>
        <Subtitle2 block>
          <PageLink url={visit.url}>{displayTitle(visit)}</PageLink>
        </Subtitle2>
        <Text className={styles.url}>{visit.url}</Text>
      </div>
      <dl className={styles.fields}>
        <Field label={t("detail.started")}>{format.dateTime(visit.startedAt)}</Field>
        <Field label={t("detail.ended")}>
          {visit.endedAt === null ? t("detail.endUnknown") : format.dateTime(visit.endedAt)}
        </Field>
        <Field label={t("detail.duration")}>{format.duration(visit.durationMs)}</Field>
        <Field label={t("detail.foreground")}>{format.duration(visit.foregroundMs)}</Field>
        <Field label={t("detail.active")}>{format.duration(visit.activeMs)}</Field>
        <Field label={t("detail.device")}>
          {visit.deviceName} · {visit.profileName} (
          {oneOf(BROWSERS, visit.browser) ? t(`browser.${visit.browser}`) : visit.browser})
        </Field>
        <Field label={t("detail.source")}>{source}</Field>
        <Field label={t("detail.transition")}>
          {[transitionLabel(t, visit.transition), ...visit.qualifiers].join(", ")}
        </Field>
        {endReason !== null && <Field label={t("detail.endReason")}>{endReason}</Field>}
        {openerVisitId !== null && (
          <Field label={t("detail.opener")}>
            <Link
              as="button"
              onClick={() =>
                void navigate({ search: (prev) => ({ ...prev, visit: openerVisitId }) })
              }
            >
              {t("detail.openerLink", { id: openerVisitId })}
            </Link>
          </Field>
        )}
      </dl>
      {titles.length > 1 && (
        <section>
          <Text weight="semibold">{t("detail.titles")}</Text>
          <ul className={styles.list}>
            {titles.map((s) => (
              <li key={`${s.observedAt}:${s.title}`}>
                {format.time(s.observedAt)} {s.title}
              </li>
            ))}
          </ul>
        </section>
      )}
      {intervals.length > 0 && (
        <section>
          <Text weight="semibold">{t("detail.intervals")}</Text>
          <ul className={styles.list}>
            {intervals.map((i) => (
              <li key={i.start}>
                {t("detail.interval", {
                  state: oneOf(INTERVAL_STATES, i.state) ? t(`interval.${i.state}`) : i.state,
                  start: format.time(i.start),
                  end: format.time(i.end),
                })}{" "}
                ({format.duration(i.end - i.start)})
              </li>
            ))}
          </ul>
        </section>
      )}
      <div>
        <Button onClick={() => copy.mutate(visit.url)}>{t("detail.copy")}</Button>{" "}
        {isWebUrl(visit.url) && (
          <Button as="a" href={visit.url} target="_blank" rel="noopener noreferrer">
            {t("detail.open")}
          </Button>
        )}
        {copy.isSuccess && <Text role="status"> {t("detail.copied")}</Text>}
        {copy.isError && (
          <Text role="alert"> {t("detail.copyFailed", { code: errorCode(copy.error) })}</Text>
        )}
      </div>
    </div>
  );
}

export function VisitDetailDialog(props: { id: number | undefined; onClose: () => void }) {
  const t = useT(historyMessages);
  return (
    <Dialog open={props.id !== undefined} onOpenChange={(_, d) => !d.open && props.onClose()}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>{t("detail.title")}</DialogTitle>
          <DialogContent>
            {props.id !== undefined && <DetailBody key={props.id} id={props.id} />}
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" onClick={props.onClose}>
              {t("detail.close")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
