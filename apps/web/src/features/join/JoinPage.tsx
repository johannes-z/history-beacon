import {
  Body1,
  Button,
  Caption1,
  Card,
  Field,
  Input,
  Link,
  makeStyles,
  MessageBar,
  MessageBarBody,
  Spinner,
  Subtitle1,
  Title3,
  tokens,
} from "@fluentui/react-components";
import { History24Filled } from "@fluentui/react-icons/svg/history";
import { Type } from "@sinclair/typebox";
import { useMutation } from "@tanstack/react-query";
import { useSearch } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { api, ApiError, unwrap } from "../../app/api.ts";
import { useT } from "../../app/display.tsx";
import { shellMessages } from "../../app/messages.ts";
import { joinMessages } from "./messages.ts";

/** Route search params of this page, merged with the global ones (q, range, from, to). */
export const joinSearch = Type.Object({
  // Same-origin relative paths only, like the server's safeReturnTo: no open redirect.
  returnTo: Type.Optional(Type.String({ pattern: "^/(?![/\\\\])", maxLength: 2000 })),
});

const KNOWN_ERRORS = ["invalid_sync_code", "rate_limited", "bad_origin", "validation"] as const;

// The page runs without the app shell (no session yet), so it brings its own top bar and canvas.
const useStyles = makeStyles({
  root: {
    minHeight: "100vh",
    display: "flex",
    flexDirection: "column",
    backgroundColor: tokens.colorNeutralBackground2,
  },
  bar: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    minHeight: "53px",
    boxSizing: "border-box",
    padding: `${tokens.spacingVerticalS} ${tokens.spacingHorizontalL}`,
    backgroundColor: tokens.colorNeutralBackground1,
    borderBottom: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
  },
  logo: { color: tokens.colorBrandForeground1 },
  main: {
    display: "grid",
    justifyItems: "center",
    padding: `${tokens.spacingVerticalXL} ${tokens.spacingHorizontalL}`,
  },
  card: { width: "100%", maxWidth: "440px", boxSizing: "border-box" },
  // minmax(0, 1fr): a message bar measures itself on one line and would otherwise widen the form past the card.
  form: { display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: tokens.spacingVerticalL },
  intro: { display: "grid", gap: tokens.spacingVerticalXS },
  title: { margin: 0 },
  description: { color: tokens.colorNeutralForeground2 },
  code: { fontFamily: tokens.fontFamilyMonospace, letterSpacing: "0.05em" },
  note: { margin: 0, color: tokens.colorNeutralForeground3 },
});

/** The QR code links to /join#<code> (or #code=<code>); the fragment never reaches the server. */
function codeFromFragment(hash: string): string {
  const raw = hash.replace(/^#/, "");
  return (new URLSearchParams(raw).get("code") ?? raw).trim();
}

// Module scope, not a ref: the fragment is consumed once per page load, also under StrictMode's double effects.
let fragmentConsumed = false;

export function JoinPage() {
  const t = useT(joinMessages);
  const shell = useT(shellMessages);
  const styles = useStyles();
  const returnTo = useSearch({ strict: false }).returnTo ?? "/history";
  const [initialCode] = useState(() => (fragmentConsumed ? "" : codeFromFragment(location.hash)));
  const [code, setCode] = useState(initialCode);
  const join = useMutation({
    mutationFn: (syncCode: string) => unwrap(api.auth.join.post({ syncCode })),
    // A full load, so the app starts with the new session cookie.
    onSuccess: () => location.replace(returnTo),
  });
  const { mutate } = join;

  useEffect(() => {
    if (fragmentConsumed || !initialCode) return;
    fragmentConsumed = true;
    history.replaceState(history.state, "", `${location.pathname}${location.search}`);
    mutate(initialCode);
  }, [initialCode, mutate]);

  const errorCode =
    join.error instanceof ApiError ? join.error.code : join.error ? join.error.name : null;
  const knownError = KNOWN_ERRORS.find((c) => c === errorCode);
  const busy = join.isPending || join.isSuccess;
  const fromQr = initialCode !== "" && code === initialCode && errorCode === null;

  return (
    <div className={styles.root}>
      <header className={styles.bar}>
        <History24Filled className={styles.logo} />
        <Subtitle1>{shell("appName")}</Subtitle1>
      </header>
      <main className={styles.main}>
        <Card size="large" className={styles.card}>
          <form
            className={styles.form}
            onSubmit={(e) => {
              e.preventDefault();
              if (code.trim()) join.mutate(code.trim());
            }}
          >
            <div className={styles.intro}>
              <Title3 as="h1" className={styles.title}>
                {t("title")}
              </Title3>
              <Body1 className={styles.description}>{t("description")}</Body1>
            </div>
            <Field
              label={t("code")}
              required
              validationState={fromQr ? "success" : "none"}
              validationMessage={fromQr ? t("fromQr") : undefined}
            >
              <Input
                size="large"
                className={styles.code}
                value={code}
                maxLength={64}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                placeholder="XXXXX-XXXXX-XXXXX-XXXXX-XXXXX"
                onChange={(_, d) => setCode(d.value)}
              />
            </Field>
            {errorCode !== null && (
              <MessageBar intent="error">
                <MessageBarBody>
                  {knownError ? t(`error.${knownError}`) : t("error.generic", { code: errorCode })}
                </MessageBarBody>
              </MessageBar>
            )}
            {busy ? (
              <Spinner size="small" label={t("joining")} />
            ) : (
              <Button type="submit" appearance="primary" size="large" disabled={!code.trim()}>
                {t("submit")}
              </Button>
            )}
            <MessageBar intent="warning">
              <MessageBarBody>{t("warning")}</MessageBarBody>
            </MessageBar>
            <Caption1 as="p" className={styles.note}>
              {t("sessionNote")}{" "}
              <Link href={`/api/v1/auth/login?returnTo=${encodeURIComponent(returnTo)}`}>
                {t("signIn")}
              </Link>
            </Caption1>
          </form>
        </Card>
      </main>
    </div>
  );
}
