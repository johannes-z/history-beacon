import {
  Button,
  Field,
  Input,
  MessageBar,
  MessageBarBody,
  MessageBarTitle,
  Radio,
  RadioGroup,
} from "@fluentui/react-components";
import { useState } from "react";
import { api, Hello } from "../../api.ts";
import type { WorkerStatus } from "../../messages.ts";
import type { Settings } from "../../store/settings.ts";
import { errorText, useAction, usePage } from "../page.tsx";
import { FormActions, FormRow } from "./FormRow.tsx";
import { Section, useSectionStyles } from "./Section.tsx";
import {
  disconnect,
  join,
  joinDevices,
  parseServerUrl,
  requestHostAccess,
  type JoinDevice,
} from "./join.ts";

type Step = { kind: "form" } | { kind: "chooseDevice"; origin: string; devices: JoinDevice[] };

const CONNECTION_INTENTS = {
  connected: "success",
  error: "warning",
  disconnected: "warning",
  unconfigured: "info",
} as const;

function JoinForm(props: { settings: Settings; onDone: () => void }) {
  const { t } = usePage();
  const styles = useSectionStyles();
  const [server, setServer] = useState(props.settings.serverUrl ?? "");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<Step>({ kind: "form" });
  const [deviceChoice, setDeviceChoice] = useState("new");
  const action = useAction();
  const origin = parseServerUrl(server);

  const start = () =>
    action.run(async () => {
      if (!origin) return;
      // The permission request has to come before any other await to keep the user gesture.
      if (!(await requestHostAccess(origin))) throw new Error(t("connect.permissionDenied"));
      const devices = await joinDevices(origin, code);
      if (devices.length === 0) {
        await join(origin, code, null);
        props.onDone();
      } else {
        setStep({ kind: "chooseDevice", origin, devices });
      }
    });

  const finish = (chosen: Extract<Step, { kind: "chooseDevice" }>) =>
    action.run(async () => {
      await join(chosen.origin, code, deviceChoice === "new" ? null : Number(deviceChoice));
      props.onDone();
    });

  return (
    <div className={styles.stack}>
      {step.kind === "form" ? (
        <>
          <FormRow>
            <Field
              label={t("connect.server")}
              hint={t("connect.serverHint")}
              validationMessage={server && !origin ? t("connect.serverInvalid") : undefined}
            >
              <Input
                value={server}
                placeholder="https://history.example.com"
                onChange={(_, d) => setServer(d.value)}
              />
            </Field>
            <Field label={t("connect.code")} hint={t("connect.codeHint")}>
              <Input
                value={code}
                onChange={(_, d) => setCode(d.value)}
                autoComplete="off"
                spellCheck={false}
              />
            </Field>
          </FormRow>
          <div className={styles.row}>
            <Button
              appearance="primary"
              disabled={!origin || code.trim().length < 10 || action.busy}
              onClick={() => void start()}
            >
              {t("connect.submit")}
            </Button>
          </div>
          <MessageBar intent="info">
            <MessageBarBody>{t("connect.joinInfo")}</MessageBarBody>
          </MessageBar>
        </>
      ) : (
        <>
          <Field label={t("connect.whichDevice")} hint={t("connect.whichDeviceHint")}>
            <RadioGroup value={deviceChoice} onChange={(_, d) => setDeviceChoice(d.value)}>
              {step.devices.map((d) => (
                <Radio key={d.id} value={String(d.id)} label={d.name} />
              ))}
              <Radio value="new" label={t("connect.newDevice")} />
            </RadioGroup>
          </Field>
          <div className={styles.row}>
            <Button appearance="primary" disabled={action.busy} onClick={() => void finish(step)}>
              {t("connect.finish")}
            </Button>
            <Button disabled={action.busy} onClick={() => setStep({ kind: "form" })}>
              {t("action.back")}
            </Button>
          </div>
        </>
      )}
      {action.error !== null && (
        <MessageBar intent="error">
          <MessageBarBody>{errorText(t, action.error)}</MessageBarBody>
        </MessageBar>
      )}
    </div>
  );
}

export function Connection(props: { settings: Settings; status: WorkerStatus }) {
  const { t, format } = usePage();
  const styles = useSectionStyles();
  const [rejoin, setRejoin] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);
  const action = useAction();
  const connected = props.settings.apiKey !== null;
  const { connection } = props.status;

  const test = () =>
    action.run(async () => {
      setTestResult(null);
      const started = performance.now();
      const res = await api(props.settings, Hello, {
        method: "GET",
        path: "/ingest/hello",
      });
      const ms = Math.round(performance.now() - started);
      setTestResult(
        t("connect.testOk", {
          device: res.body?.device.name ?? "",
          profile: res.body?.profile.name ?? "",
          ms,
        }),
      );
    });

  if (!connected || rejoin)
    return (
      <Section title={t("section.connection")} description={t("connect.joinExplain")}>
        <JoinForm settings={props.settings} onDone={() => setRejoin(false)} />
      </Section>
    );

  return (
    <Section title={t("section.connection")} description={t("connect.explain")}>
      <div className={styles.stack}>
        <FormRow>
          <Field label={t("connect.server")}>
            <Input value={props.settings.serverUrl ?? ""} readOnly />
          </Field>
          <FormActions>
            <Button disabled={action.busy} onClick={() => void test()}>
              {t("connect.test")}
            </Button>
            <Button onClick={() => setRejoin(true)}>{t("connect.rejoin")}</Button>
            <Button disabled={action.busy} onClick={() => void action.run(disconnect)}>
              {t("connect.disconnect")}
            </Button>
          </FormActions>
        </FormRow>
        <MessageBar intent={CONNECTION_INTENTS[connection]}>
          <MessageBarBody>
            <MessageBarTitle>{t(`connection.${connection}`)}</MessageBarTitle>
            {connection === "disconnected"
              ? t("connect.revoked")
              : t("connect.summary", {
                  device: props.status.deviceName ?? "–",
                  profile: props.status.profileName ?? "–",
                  time: props.status.lastSuccessAt
                    ? format.dateTime(props.status.lastSuccessAt)
                    : t("value.never"),
                })}
          </MessageBarBody>
        </MessageBar>
        {testResult && (
          <MessageBar intent="success">
            <MessageBarBody>{testResult}</MessageBarBody>
          </MessageBar>
        )}
        {action.error !== null && (
          <MessageBar intent="error">
            <MessageBarBody>{errorText(t, action.error)}</MessageBarBody>
          </MessageBar>
        )}
      </div>
    </Section>
  );
}
