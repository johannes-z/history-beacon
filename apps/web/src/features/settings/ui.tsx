import {
  Body1,
  Button,
  Caption1,
  Card,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Input,
  makeStyles,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  Subtitle2,
  tableHeaderCellClassNames,
  Toast,
  ToastTitle,
  tokens,
  useToastController,
} from "@fluentui/react-components";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { loginUrl } from "../../app/api.ts";
import { errorCode } from "../../app/shell/PageError.tsx";
import { useT } from "../../app/display.tsx";
import { useMe } from "../../app/session.ts";
import { settingsMessages } from "./messages.ts";

export const TOASTER_ID = "settings-toaster";

export const useSettingsStyles = makeStyles({
  // minmax(0, 1fr): a wide child (table, message bar) must not widen the column past the card.
  stack: { display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: tokens.spacingVerticalXL },
  card: { display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: tokens.spacingVerticalM },
  list: { display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: tokens.spacingVerticalM },
  cardHeader: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: tokens.spacingHorizontalM,
  },
  intro: { display: "grid", gap: tokens.spacingVerticalXS },
  row: { display: "flex", flexWrap: "wrap", alignItems: "end", gap: tokens.spacingHorizontalM },
  grow: { flex: "1 1 220px", minWidth: 0 },
  // A long list scrolls inside its table, under the sticky header, instead of stretching the page.
  tableScroll: { maxHeight: "480px", minWidth: 0 },
  // A table standing on its own in a card gets a frame, as the deck's session and device tables do.
  frame: {
    overflowX: "auto",
    minWidth: 0,
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusMedium,
  },
  muted: { color: tokens.colorNeutralForeground3 },
  heading: { margin: 0 },
  mono: { fontFamily: tokens.fontFamilyMonospace, overflowWrap: "anywhere" },
  // Tables lay out columns at equal widths; on a phone the button column only needs the button.
  actionsColumn: { width: "72px" },
  end: {
    textAlign: "end",
    justifyContent: "flex-end",
    whiteSpace: "nowrap",
    [`& .${tableHeaderCellClassNames.button}`]: { justifyContent: "flex-end" },
  },
  details: { display: "block", color: tokens.colorNeutralForeground3 },
  form: { display: "grid", gap: tokens.spacingVerticalM, maxWidth: "560px" },
  badges: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: tokens.spacingHorizontalXS,
  },
  // One device or browser profile inside a card: a framed block with a shaded header strip.
  block: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusMedium,
    overflow: "hidden",
  },
  blockHeader: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: `${tokens.spacingVerticalXS} ${tokens.spacingHorizontalS}`,
    minHeight: "48px",
    boxSizing: "border-box",
    // Same inset as Fluent's table cells, so the device icon lines up with the profile column below.
    padding: `${tokens.spacingVerticalS} ${tokens.spacingHorizontalS}`,
    backgroundColor: tokens.colorNeutralBackground2,
    borderBottom: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
  },
  blockTitle: { flex: "1 1 0", minWidth: 0, display: "grid" },
  blockIcon: { color: tokens.colorNeutralForeground2, flexShrink: 0 },
  blockBody: { padding: `${tokens.spacingVerticalM} ${tokens.spacingHorizontalS}`, minWidth: 0 },
  // Fluent's Badge is one 20px line; a long status in a narrow column wraps inside it instead of overflowing.
  wrappingBadge: {
    height: "auto",
    minHeight: "20px",
    paddingBlock: tokens.spacingVerticalXXS,
    borderRadius: tokens.borderRadiusMedium,
    textAlign: "start",
  },
  // Many figures don't fit a table row in a settings card; labelled figures wrap to the width instead.
  fields: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))",
    gap: `${tokens.spacingVerticalS} ${tokens.spacingHorizontalL}`,
    margin: 0,
  },
  field: {
    display: "grid",
    minWidth: 0,
    "& dd": { margin: 0, fontVariantNumeric: "tabular-nums" },
  },
  // A shaded inset inside a card, like the deck's preview and URL test panels.
  panel: {
    display: "grid",
    gap: tokens.spacingVerticalS,
    padding: `${tokens.spacingVerticalM} ${tokens.spacingHorizontalL}`,
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorNeutralBackground3,
    minWidth: 0,
  },
});

export function useNotify() {
  const { dispatchToast } = useToastController(TOASTER_ID);
  return (title: string) =>
    dispatchToast(
      <Toast>
        <ToastTitle>{title}</ToastTitle>
      </Toast>,
      { intent: "success" },
    );
}

/** A mutation that reports success as a toast and refreshes every query (names show up on all pages). */
export function useAction<V, R>(
  mutationFn: (vars: V) => Promise<R>,
  success: (result: R, vars: V) => string,
) {
  const qc = useQueryClient();
  const notify = useNotify();
  return useMutation({
    mutationFn,
    onSuccess: (result, vars) => notify(success(result, vars)),
    // Also after a failure: a batch (e.g. signing out several sessions) may have partly succeeded.
    onSettled: () => qc.invalidateQueries(),
  });
}

const KNOWN_ERRORS = [
  "fresh_login_required",
  "name_taken",
  "not_found",
  "unknown_device",
  "unknown_profile",
  "unknown_category",
  "cannot_disable_self",
  "cannot_delete_self",
  "forbidden",
  "validation",
  "rate_limited",
  "bad_csrf",
  "bad_origin",
  "unauthenticated",
] as const;

export function FreshLoginButton(props: { label?: string }) {
  const t = useT(settingsMessages);
  const me = useMe();
  if (me.data?.oidcAvailable === false) return null;
  return (
    <Button as="a" href={loginUrl({ fresh: true })}>
      {props.label ?? t("fresh.signIn")}
    </Button>
  );
}

/** One labelled figure of a `fields` list. */
export function Figure(props: { label: string; children: ReactNode }) {
  const styles = useSettingsStyles();
  return (
    <div className={styles.field}>
      <dt>
        <Caption1 className={styles.muted}>{props.label}</Caption1>
      </dt>
      <dd>{props.children}</dd>
    </div>
  );
}

/** Admin pages load only with a recent sign-in; the server refuses their requests otherwise. */
export function RequireFreshLogin(props: { children: ReactNode }) {
  const t = useT(settingsMessages);
  const me = useMe();
  if (me.data?.freshLogin) return props.children;
  return (
    <MessageBar intent="info">
      <MessageBarBody>{t("fresh.adminHint")}</MessageBarBody>
      <MessageBarActions>
        <FreshLoginButton />
      </MessageBarActions>
    </MessageBar>
  );
}

/** A failed save or other action; failed loads are reported once per page by the shell instead. */
export function ErrorBar(props: { error: unknown }) {
  if (props.error === null || props.error === undefined) return null;
  return <ErrorCodeBar code={errorCode(props.error)} />;
}

export function ErrorCodeBar(props: { code: string }) {
  const t = useT(settingsMessages);
  const { code } = props;
  const known = KNOWN_ERRORS.find((c) => c === code);
  return (
    <MessageBar intent="error">
      <MessageBarBody>{known ? t(`error.${known}`) : t("error.generic", { code })}</MessageBarBody>
      {code === "fresh_login_required" && (
        <MessageBarActions>
          <FreshLoginButton />
        </MessageBarActions>
      )}
    </MessageBar>
  );
}

/** Stands in for data that failed to load; the page's one error bar says why and offers a retry. */
export function Unavailable() {
  const t = useT(settingsMessages);
  const styles = useSettingsStyles();
  return <Body1 className={styles.muted}>{t("state.unavailable")}</Body1>;
}

/** Loading and error states of a query; renders children only with data, `skeleton` until then. */
export function QueryView<T>(props: {
  query: { data: T | undefined; error: unknown };
  skeleton: ReactNode;
  children: (data: T) => ReactNode;
}) {
  if (props.query.data !== undefined) return props.children(props.query.data);
  if (props.query.error) return <Unavailable />;
  return props.skeleton;
}

export function SettingsCard(props: {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  const styles = useSettingsStyles();
  return (
    <Card size="large" className={styles.card}>
      <div className={styles.intro}>
        <div className={styles.cardHeader}>
          <Subtitle2 as="h2" className={styles.heading}>
            {props.title}
          </Subtitle2>
          {props.action}
        </div>
        {props.description && <Body1 className={styles.muted}>{props.description}</Body1>}
      </div>
      {props.children}
    </Card>
  );
}

export function ConfirmDialog(props: {
  open: boolean;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  pending: boolean;
  error: unknown;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const t = useT(settingsMessages);
  const styles = useSettingsStyles();
  return (
    <Dialog open={props.open} onOpenChange={(_, d) => !d.open && props.onClose()}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>{props.title}</DialogTitle>
          <DialogContent>
            <div className={styles.form}>
              {props.children}
              <ErrorBar error={props.error} />
            </div>
          </DialogContent>
          <DialogActions>
            <Button onClick={props.onClose}>{t("action.cancel")}</Button>
            <Button appearance="primary" disabled={props.pending} onClick={props.onConfirm}>
              {props.confirmLabel}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

function TextForm(props: {
  title: string;
  label: string;
  initial: string;
  submitLabel: string;
  pending: boolean;
  error: unknown;
  maxLength: number;
  onSubmit: (value: string) => void;
  onClose: () => void;
}) {
  const t = useT(settingsMessages);
  const styles = useSettingsStyles();
  const [value, setValue] = useState(props.initial);
  const trimmed = value.trim();
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (trimmed) props.onSubmit(trimmed);
      }}
    >
      <DialogBody>
        <DialogTitle>{props.title}</DialogTitle>
        <DialogContent>
          <div className={styles.form}>
            <Field label={props.label} required>
              <Input
                value={value}
                maxLength={props.maxLength}
                onChange={(_, d) => setValue(d.value)}
              />
            </Field>
            <ErrorBar error={props.error} />
          </div>
        </DialogContent>
        <DialogActions>
          <Button onClick={props.onClose}>{t("action.cancel")}</Button>
          <Button type="submit" appearance="primary" disabled={props.pending || !trimmed}>
            {props.submitLabel}
          </Button>
        </DialogActions>
      </DialogBody>
    </form>
  );
}

/** Single text field dialog (rename); the draft starts from `initial` each time the dialog opens. */
export function TextDialog(props: {
  open: boolean;
  title: string;
  label: string;
  initial: string;
  submitLabel: string;
  pending: boolean;
  error: unknown;
  maxLength?: number;
  onSubmit: (value: string) => void;
  onClose: () => void;
}) {
  return (
    <Dialog open={props.open} onOpenChange={(_, d) => !d.open && props.onClose()}>
      <DialogSurface>
        {props.open && <TextForm {...props} maxLength={props.maxLength ?? 120} />}
      </DialogSurface>
    </Dialog>
  );
}
