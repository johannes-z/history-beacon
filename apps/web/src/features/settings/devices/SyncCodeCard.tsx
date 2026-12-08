import {
  Button,
  Caption1,
  Checkbox,
  makeStyles,
  MessageBar,
  MessageBarBody,
  Skeleton,
  SkeletonItem,
  Text,
  tokens,
  webLightTheme,
} from "@fluentui/react-components";
import { Copy20Regular } from "@fluentui/react-icons/svg/copy";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { api, ApiError, unwrap } from "../../../app/api.ts";
import { useT } from "../../../app/display.tsx";
import { useMe } from "../../../app/session.ts";
import { settingsMessages } from "../messages.ts";
import {
  ConfirmDialog,
  ErrorBar,
  ErrorCodeBar,
  FreshLoginButton,
  SettingsCard,
  Unavailable,
  useNotify,
  useSettingsStyles,
} from "../ui.tsx";
import { SkeletonLines } from "../../../components/Skeletons.tsx";
import { QrCode } from "./QrCode.tsx";

const SYNC_CODE_KEY = ["settings", "sync-code"];

type SyncCode = Awaited<ReturnType<typeof getSyncCode>>;
const getSyncCode = () => unwrap(api["sync-code"].get());

// An old sign-in is an expected answer to "show the code", not a failed load.
async function fetchSyncCode(): Promise<
  ({ kind: "code" } & SyncCode) | { kind: "freshLoginRequired" }
> {
  try {
    return { kind: "code", ...(await getSyncCode()) };
  } catch (err) {
    if (err instanceof ApiError && err.code === "fresh_login_required")
      return { kind: "freshLoginRequired" };
    throw err;
  }
}

const useStyles = makeStyles({
  code: {
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase500,
    lineHeight: tokens.lineHeightBase500,
    fontWeight: tokens.fontWeightSemibold,
    letterSpacing: "0.08em",
    overflowWrap: "anywhere",
  },
  reveal: {
    display: "flex",
    flexWrap: "wrap",
    gap: tokens.spacingHorizontalXXL,
    alignItems: "start",
  },
  details: { display: "grid", gap: tokens.spacingVerticalM, flex: "1 1 320px", minWidth: 0 },
  // Always light, also in the dark theme: the code must stay dark on light to scan.
  figure: {
    margin: 0,
    display: "grid",
    justifyItems: "center",
    gap: tokens.spacingVerticalXS,
    padding: tokens.spacingHorizontalM,
    backgroundColor: webLightTheme.colorNeutralBackground1,
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusMedium,
  },
  // As wide as the code above it.
  figureCaption: {
    margin: 0,
    maxWidth: "200px",
    textAlign: "center",
    color: webLightTheme.colorNeutralForeground3,
  },
  // Same box as the QR code it stands in for.
  qr: { width: "200px", height: "200px", maxWidth: "100%" },
});

function Warning() {
  const t = useT(settingsMessages);
  return (
    <MessageBar intent="warning">
      <MessageBarBody>{t("syncCode.warning")}</MessageBarBody>
    </MessageBar>
  );
}

function RevealedCode(props: { onHide: () => void; reset: ReactNode }) {
  const t = useT(settingsMessages);
  const styles = useStyles();
  const shared = useSettingsStyles();
  const notify = useNotify();
  // Not cached after hiding: the code is a password for the whole account.
  const code = useQuery({
    queryKey: SYNC_CODE_KEY,
    queryFn: fetchSyncCode,
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
  });
  const copy = useMutation({
    mutationFn: (text: string) => navigator.clipboard.writeText(text),
    onSuccess: () => notify(t("syncCode.copied")),
  });
  const data = code.data;
  if (code.error) return <Unavailable />;
  if (data?.kind === "freshLoginRequired") return <ErrorCodeBar code="fresh_login_required" />;
  if (!data)
    return (
      <div className={styles.reveal}>
        <div className={styles.details}>
          <SkeletonLines lines={3} size={20} />
        </div>
        <Skeleton aria-hidden className={styles.figure}>
          <SkeletonItem shape="square" className={styles.qr} />
        </Skeleton>
      </div>
    );
  return (
    <div className={styles.reveal}>
      <div className={styles.details}>
        <output aria-label={t("syncCode.title")} className={styles.code}>
          {data.code}
        </output>
        <Warning />
        <div className={shared.row}>
          <Button icon={<Copy20Regular />} onClick={() => copy.mutate(data.code)}>
            {t("syncCode.copyCode")}
          </Button>
          <Button onClick={() => copy.mutate(data.joinUrl)}>{t("syncCode.copyLink")}</Button>
          <Button onClick={props.onHide}>{t("syncCode.hide")}</Button>
          {props.reset}
        </div>
        <Caption1 className={shared.mono}>{data.joinUrl}</Caption1>
        <ErrorBar error={copy.error} />
      </div>
      <figure className={styles.figure}>
        <QrCode value={data.joinUrl} label={t("syncCode.qrLabel")} />
        <Caption1 as="p" className={styles.figureCaption}>
          {t("syncCode.qrHint")}
        </Caption1>
      </figure>
    </div>
  );
}

export function SyncCodeCard() {
  const t = useT(settingsMessages);
  const styles = useSettingsStyles();
  const me = useMe();
  const qc = useQueryClient();
  const notify = useNotify();
  const [revealed, setRevealed] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [signOutEverything, setSignOutEverything] = useState(false);
  const reset = useMutation({
    mutationFn: (signOut: boolean) =>
      unwrap(api["sync-code"].reset.post({ signOutEverything: signOut })),
    onSuccess: async (result, signOut) => {
      qc.setQueryData(SYNC_CODE_KEY, { kind: "code", ...result });
      notify(t(signOut ? "syncCode.resetAll.done" : "syncCode.reset.done"));
      await qc.invalidateQueries({ queryKey: ["settings"] });
    },
  });
  const fresh = me.data?.freshLogin === true;
  const resetButton = (
    <Button
      onClick={() => {
        reset.reset();
        setSignOutEverything(false);
        setConfirming(true);
      }}
    >
      {t("syncCode.reset")}
    </Button>
  );

  return (
    <SettingsCard title={t("syncCode.title")} description={t("syncCode.description")}>
      {revealed ? (
        <RevealedCode onHide={() => setRevealed(false)} reset={resetButton} />
      ) : (
        <>
          <Warning />
          <div className={styles.row}>
            {fresh ? (
              <Button appearance="primary" onClick={() => setRevealed(true)}>
                {t("syncCode.show")}
              </Button>
            ) : (
              <FreshLoginButton label={t("syncCode.signInToShow")} />
            )}
            {resetButton}
          </div>
        </>
      )}
      <ConfirmDialog
        open={confirming}
        title={t("syncCode.reset.title")}
        confirmLabel={t("syncCode.reset")}
        pending={reset.isPending}
        error={reset.error}
        onClose={() => setConfirming(false)}
        onConfirm={() =>
          reset.mutate(signOutEverything, {
            onSuccess: () => {
              setConfirming(false);
              setRevealed(true);
            },
          })
        }
      >
        <Text>{t("syncCode.reset.body")}</Text>
        <Checkbox
          checked={signOutEverything}
          onChange={(_, d) => setSignOutEverything(d.checked === true)}
          label={t("syncCode.reset.signOutEverything")}
        />
      </ConfirmDialog>
    </SettingsCard>
  );
}
